from datetime import date as Date, datetime, time as Time, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.admin_guard import require_admin
from app.db.deps import get_db
from app.models.candidat import Candidat
from app.models.demi_journee import DemiJournee
from app.models.epreuve import Epreuve
from app.models.journee_type import JourneeType
from app.models.planning import Planning
from app.models.planning_salle_defaut import PlanningMatiereSalleDefaut
from app.schemas.apply_journee_type import ApplyJourneeTypeIn
from app.schemas.day_view import DayDemiJourneeOut, DayEpreuveOut, DayViewOut
from app.schemas.epreuve import EpreuveUpdate
from app.schemas.generation import GenerateEpreuvesIn, SkipRange
from app.schemas.planning import PlanningCreate, PlanningOut, PlanningUpdate
from app.services.excel import export_planning, export_template, import_epreuves
from app.services.fermeture import appliquer_fermeture_auto, fermeture_auto_atteinte, message_reouverture_impossible
from app.services.generation import apply_journee_type, generate_for_demi_journee, numeroter_triplets
from app.services.inscriptions import annuler_inscriptions_orphelines
from app.services.monitoring import signaler_detail
from app.core.telechargement import content_disposition


class CreateSessionIn(BaseModel):
    """Crée une demi-journée et génère ses épreuves en une seule requête."""
    date: Date
    type: str = Field(pattern="^(MATIN|APRES_MIDI)$")
    heure_debut: Time
    heure_fin: Time
    matieres: List[str] = Field(min_length=1)
    duree_minutes: int = Field(ge=5, le=240)
    pause_minutes: int = Field(default=0, ge=0, le=120)
    preparation_minutes: int = Field(default=0, ge=0, le=120)
    salles_par_matiere: int = Field(default=1, ge=1, le=50)
    nb_slots: Optional[int] = Field(default=None, ge=1)
    skip_ranges: List[SkipRange] = Field(default_factory=list)

router = APIRouter(
    prefix="/admin/plannings",
    tags=["plannings"],
    dependencies=[Depends(require_admin)],
)


# ── CRUD ──────────────────────────────────────────────────────────────────────

@router.get("/", response_model=List[PlanningOut])
def list_plannings(db: Session = Depends(get_db)):
    plannings = db.query(Planning).order_by(Planning.id).all()
    appliquer_fermeture_auto(db, plannings)
    return plannings


def _planning_qui_chevauche(db: Session, debut, fin, sauf_id: Optional[int] = None) -> Optional[Planning]:
    """Autre planning ayant au moins un jour en commun avec [debut, fin] (bornes incluses).
    Deux plannings sur les mêmes jours se partagent examinateurs, salles et surveillants sans
    que les écrans (qui n'en affichent qu'un) le montrent : c'est interdit."""
    q = db.query(Planning).filter(Planning.date_debut <= fin, Planning.date_fin >= debut)
    if sauf_id is not None:
        q = q.filter(Planning.id != sauf_id)
    return q.order_by(Planning.date_debut).first()


def _message_chevauchement(autre: Planning) -> str:
    fr = lambda d: d.strftime("%d/%m/%Y")
    return (
        f"Ces dates chevauchent le planning « {autre.nom} » (du {fr(autre.date_debut)} au "
        f"{fr(autre.date_fin)}). Deux plannings ne peuvent pas avoir de jours en commun : "
        f"choisissez d'autres dates ou modifiez celles de « {autre.nom} »."
    )


@router.post("/", response_model=PlanningOut, status_code=201)
def create_planning(body: PlanningCreate, db: Session = Depends(get_db)):
    autre = _planning_qui_chevauche(db, body.date_debut, body.date_fin)
    if autre is not None:
        raise HTTPException(status_code=409, detail=_message_chevauchement(autre))
    planning = Planning(**body.model_dump())
    db.add(planning)
    db.commit()
    db.refresh(planning)
    return planning


@router.get("/{planning_id}", response_model=PlanningOut)
def get_planning(planning_id: int, db: Session = Depends(get_db)):
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")
    appliquer_fermeture_auto(db, [p])
    return p


@router.put("/{planning_id}", response_model=PlanningOut)
def update_planning(planning_id: int, body: PlanningUpdate, db: Session = Depends(get_db)):
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")
    ancien_statut = p.statut
    anciennes_dates = (p.date_debut, p.date_fin)
    for field, value in body.model_dump(exclude_none=True).items():
        setattr(p, field, value)
    # Dates changées : pas de jour en commun avec un autre planning (un chevauchement déjà
    # existant n'empêche pas de modifier le reste du planning)
    if (p.date_debut, p.date_fin) != anciennes_dates:
        autre = _planning_qui_chevauche(db, p.date_debut, p.date_fin, sauf_id=p.id)
        if autre is not None:
            detail = _message_chevauchement(autre)
            db.rollback()
            raise HTTPException(status_code=409, detail=detail)
    # Délai de fermeture : null envoyé explicitement = plus de fermeture automatique
    if "delai_fermeture_jours" in body.model_fields_set:
        p.delai_fermeture_jours = body.delai_fermeture_jours
    if p.statut == "OUVERT" and fermeture_auto_atteinte(p):
        if ancien_statut == "CLOS":
            # Réouverture demandée alors que l'échéance est passée : refus explicite
            detail = message_reouverture_impossible(p)  # avant rollback (qui recharge p)
            db.rollback()
            raise HTTPException(status_code=409, detail=detail)
        p.statut = "CLOS"  # échéance déjà passée (délai réduit, date de fin avancée…)
    db.commit()
    db.refresh(p)
    return p


@router.delete("/{planning_id}", status_code=204)
def delete_planning(planning_id: int, db: Session = Depends(get_db)):
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")
    db.delete(p)
    db.commit()


# ── Statut ────────────────────────────────────────────────────────────────────

TRANSITIONS = {
    "BROUILLON": ["OUVERT"],
    "OUVERT":    ["BROUILLON", "CLOS"],
    "CLOS":      ["OUVERT"],
}

@router.post("/{planning_id}/statut")
def changer_statut(planning_id: int, body: dict, db: Session = Depends(get_db)):
    """Change le statut du planning. Transitions autorisées : BROUILLON↔OUVERT, OUVERT↔CLOS."""
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")
    nouveau = body.get("statut", "").upper()
    if nouveau not in TRANSITIONS.get(p.statut, []):
        raise HTTPException(
            status_code=422,
            detail=f"Transition {p.statut} → {nouveau} non autorisée",
        )
    if nouveau == "OUVERT" and fermeture_auto_atteinte(p):
        raise HTTPException(status_code=409, detail=message_reouverture_impossible(p))
    p.statut = nouveau
    db.commit()
    db.refresh(p)
    return {"id": p.id, "statut": p.statut}


# ── Génération ────────────────────────────────────────────────────────────────

@router.post("/{planning_id}/apply-journee-type")
def apply_jt(planning_id: int, body: ApplyJourneeTypeIn, request: Request, db: Session = Depends(get_db)):
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")
    jt = db.get(JourneeType, body.journee_type_id)
    if not jt:
        raise HTTPException(status_code=404, detail="JourneeType not found")
    if not (p.date_debut <= body.date <= p.date_fin):
        raise HTTPException(
            status_code=422,
            detail=(
                f"Le {body.date.strftime('%d-%m-%Y')} est en dehors de la période du planning "
                f"(du {p.date_debut.strftime('%d-%m-%Y')} au {p.date_fin.strftime('%d-%m-%Y')}). "
                "Modifiez les dates du planning pour l'inclure."
            ),
        )
    result = apply_journee_type(db, planning_id, jt, body.date)
    signaler_detail(request, f"Gabarit « {jt.nom} » appliqué au {body.date.strftime('%d/%m/%Y')} ({p.nom})")
    return {"planning_id": planning_id, "date": body.date, **result}


@router.post("/{planning_id}/numeroter-triplets")
def numeroter_triplets_planning(
    planning_id: int, request: Request, simulation: bool = Query(False), db: Session = Depends(get_db),
):
    """Numérote (T1…Tn) les journées sans numéro de triplet, d'après leur journée type,
    sans régénérer les épreuves. simulation=true : ce qui serait fait, sans rien modifier."""
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")
    r = numeroter_triplets(db, planning_id, simulation=simulation)
    if not simulation and r["numerotees"]:
        signaler_detail(request, f"Numérotation des triplets : {len(r['numerotees'])} journée(s) ({p.nom})")
    return r


@router.get("/{planning_id}/gabarits-appliques")
def gabarits_appliques(planning_id: int, db: Session = Depends(get_db)):
    """Gabarit appliqué à chaque demi-journée du planning (null = création manuelle)."""
    djs = (
        db.query(DemiJournee)
        .filter(DemiJournee.planning_id == planning_id)
        .order_by(DemiJournee.date, DemiJournee.heure_debut)
        .all()
    )
    return [
        {
            "date": dj.date.isoformat(),
            "type": dj.type,
            "journee_type_id": dj.journee_type_id,
            "journee_type_nom": dj.journee_type_nom,
            "gabarit_applique_le": dj.gabarit_applique_le.isoformat() + "Z" if dj.gabarit_applique_le else None,
        }
        for dj in djs
    ]


# ── Liste épreuves d'un planning ──────────────────────────────────────────────

@router.get("/{planning_id}/epreuves")
def list_epreuves_planning(
    planning_id: int,
    examinateur_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    """Retourne toutes les épreuves d'un planning avec leur date et examinateur."""
    from app.models.examinateur import Examinateur as ExaminateurModel
    # Demi-journées lues une fois chacune, pas répétées sur chaque épreuve (bande passante)
    djs = {d.id: d for d in db.query(DemiJournee).filter(DemiJournee.planning_id == planning_id).all()}
    q = (
        db.query(Epreuve)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(DemiJournee.planning_id == planning_id)
    )
    if examinateur_id is not None:
        q = q.filter(Epreuve.examinateur_id == examinateur_id)
    rows = [
        (e, djs[e.demi_journee_id])
        # Epreuve.id départage les salles parallèles d'un même créneau : sans lui, l'ordre
        # renvoyé par Postgres change après chaque mise à jour d'une ligne, et le rang
        # « Jury #1 / #2 » calculé côté écran (dans cet ordre) passait d'un bloc à l'autre.
        for e in q.order_by(DemiJournee.date, Epreuve.heure_debut, Epreuve.id).all()
        if e.demi_journee_id in djs
    ]

    # Batch fetch — une requête par entité au lieu de N×7 requêtes individuelles
    from app.models.salle import Salle as SalleModel
    from app.models.planche import Planche as PlancheModel
    from app.models.surveillant import Surveillant as SurveillantModel

    candidat_ids    = {e.candidat_id for e, _ in rows if e.candidat_id}
    examinateur_ids = {e.examinateur_id for e, _ in rows if e.examinateur_id} | \
                      {e.examinateur2_id for e, _ in rows if e.examinateur2_id}
    salle_ids       = {e.salle_id for e, _ in rows if e.salle_id} | \
                      {e.salle_preparation_id for e, _ in rows if e.salle_preparation_id}
    planche_ids     = {e.planche_id for e, _ in rows if e.planche_id}
    surveillant_ids = {e.surveillant_id for e, _ in rows if e.surveillant_id} | \
                       {e.surveillant2_id for e, _ in rows if e.surveillant2_id}

    candidats    = {c.id: c for c in db.query(Candidat).filter(Candidat.id.in_(candidat_ids)).all()} if candidat_ids else {}
    examinateurs = {e.id: e for e in db.query(ExaminateurModel).filter(ExaminateurModel.id.in_(examinateur_ids)).all()} if examinateur_ids else {}
    salles       = {s.id: s for s in db.query(SalleModel).filter(SalleModel.id.in_(salle_ids)).all()} if salle_ids else {}
    planches     = {p.id: p for p in db.query(PlancheModel).filter(PlancheModel.id.in_(planche_ids)).all()} if planche_ids else {}
    surveillants = {s.id: s for s in db.query(SurveillantModel).filter(SurveillantModel.id.in_(surveillant_ids)).all()} if surveillant_ids else {}

    # Triplet de la matrice de la journée type (« T5 ») : Epreuve.triplet_num ; une épreuve
    # sans numéro ajoutée à la main dans une case numérotée (salle en parallèle) prend le
    # numéro de sa case, comme dans services/triplets.groupes_du_jour. None = journée
    # générée sans matrice.
    num_case: dict = {}
    for e, dj in rows:
        if e.triplet_num is not None:
            cle_case = (dj.date, e.matiere, e.heure_debut)
            num_case[cle_case] = min(num_case.get(cle_case, e.triplet_num), e.triplet_num)

    # Épreuves rattachées à une inscription ACTIVE : une épreuve avec un candidat mais hors
    # de toute inscription (attribution directe, ex. ancien onglet « Affectation aux
    # épreuves ») n'apparaît pas dans la fiche du candidat — on la signale (hors_inscription).
    from app.models.inscription import Inscription, InscriptionEpreuve
    attribuees_ids = [e.id for e, _ in rows if e.candidat_id]
    inscrites = {
        r[0] for r in db.query(InscriptionEpreuve.epreuve_id)
        .join(Inscription, InscriptionEpreuve.inscription_id == Inscription.id)
        .filter(Inscription.statut == "ACTIVE", InscriptionEpreuve.epreuve_id.in_(attribuees_ids))
        .all()
    } if attribuees_ids else set()

    from app.services.publication import matieres_sans_planche, planche_requise
    sans_planche = matieres_sans_planche(db)

    result = []
    for epreuve, dj in rows:
        num = epreuve.triplet_num
        if num is None:
            num = num_case.get((dj.date, epreuve.matiere, epreuve.heure_debut))
        candidat     = candidats.get(epreuve.candidat_id)
        examinateur  = examinateurs.get(epreuve.examinateur_id)
        examinateur2 = examinateurs.get(epreuve.examinateur2_id)
        salle        = salles.get(epreuve.salle_id)
        salle_prep   = salles.get(epreuve.salle_preparation_id)
        planche      = planches.get(epreuve.planche_id)
        surveillant  = surveillants.get(epreuve.surveillant_id)
        surveillant2 = surveillants.get(epreuve.surveillant2_id)
        result.append({
            "id": epreuve.id,
            "date": str(dj.date),
            "demi_journee_type": dj.type,
            "matiere": epreuve.matiere,
            "heure_debut": str(epreuve.heure_debut)[:5],
            "heure_fin": str(epreuve.heure_fin)[:5],
            "preparation_minutes": epreuve.preparation_minutes,
            "statut": epreuve.statut,
            "candidat_id": candidat.id if candidat else None,
            "candidat_nom": candidat.nom if candidat else None,
            "candidat_prenom": candidat.prenom if candidat else None,
            "hors_inscription": bool(epreuve.candidat_id) and epreuve.id not in inscrites,
            "examinateur_id": examinateur.id if examinateur else None,
            "examinateur_nom": examinateur.nom if examinateur else None,
            "examinateur_prenom": examinateur.prenom if examinateur else None,
            "examinateur2_id": examinateur2.id if examinateur2 else None,
            "examinateur2_nom": examinateur2.nom if examinateur2 else None,
            "examinateur2_prenom": examinateur2.prenom if examinateur2 else None,
            "salle_id": salle.id if salle else None,
            "salle_intitule": salle.intitule if salle else None,
            "salle_verifiee": epreuve.salle_verifiee,
            "salle_preparation_id": salle_prep.id if salle_prep else None,
            "salle_preparation_intitule": salle_prep.intitule if salle_prep else None,
            "surveillant_id": surveillant.id if surveillant else None,
            "surveillant_nom": surveillant.nom if surveillant else None,
            "surveillant_prenom": surveillant.prenom if surveillant else None,
            "surveillant2_id": surveillant2.id if surveillant2 else None,
            "surveillant2_nom": surveillant2.nom if surveillant2 else None,
            "surveillant2_prenom": surveillant2.prenom if surveillant2 else None,
            "planche_id": planche.id if planche else None,
            "planche_nom": planche.nom if planche else None,
            # False : matière sans planche obligatoire (Paramétrages > Matières)
            "planche_requise": planche_requise(epreuve, sans_planche),
            "triplet": f"T{num}" if num is not None else None,
            # Pointage du surveillant : heure d'arrivée du candidat (ISO UTC)
            "presence_le": epreuve.presence_le.replace(tzinfo=timezone.utc).isoformat() if epreuve.presence_le else None,
            "incident": epreuve.incident,
            "incident_par": epreuve.incident_par,
        })
    return result


# ── Création de session (demi-journée + génération) ───────────────────────────

@router.post("/{planning_id}/sessions", status_code=201)
def create_session(
    planning_id: int,
    body: CreateSessionIn,
    db: Session = Depends(get_db),
):
    """
    Crée une demi-journée et génère ses épreuves en une seule requête.
    Niveau 1 : chaque session est indépendante avec sa propre configuration.
    Si une demi-journée du même type existe déjà ce jour-là, ses épreuves sont
    supprimées et régénérées avec les nouveaux paramètres (upsert).
    """
    planning = db.get(Planning, planning_id)
    if not planning:
        raise HTTPException(status_code=404, detail="Planning not found")

    # Upsert demi-journée
    dj = (
        db.query(DemiJournee)
        .filter_by(planning_id=planning_id, date=body.date, type=body.type)
        .first()
    )
    if dj is None:
        dj = DemiJournee(
            planning_id=planning_id,
            date=body.date,
            type=body.type,
            heure_debut=body.heure_debut,
            heure_fin=body.heure_fin,
        )
        db.add(dj)
        db.flush()
        is_new = True
    else:
        dj.heure_debut = body.heure_debut
        dj.heure_fin = body.heure_fin
        is_new = False
    # Générée à la main : ce n'est plus le gabarit
    dj.journee_type_id = dj.journee_type_nom = dj.gabarit_applique_le = None
    db.flush()

    gen_params = GenerateEpreuvesIn(
        matieres=[m.strip() for m in body.matieres if m.strip()],
        duree_minutes=body.duree_minutes,
        pause_minutes=body.pause_minutes,
        preparation_minutes=body.preparation_minutes,
        salles_par_matiere=body.salles_par_matiere,
        nb_slots=body.nb_slots,
        statut_initial="LIBRE",
        skip_ranges=body.skip_ranges,
    )
    count = generate_for_demi_journee(db, dj, gen_params)

    return {
        "demi_journee_id": dj.id,
        "is_new": is_new,
        "epreuves_created": count,
    }


# ── Modification épreuve ───────────────────────────────────────────────────────

@router.patch("/{planning_id}/epreuves/{epreuve_id}")
def patch_epreuve(
    planning_id: int,
    epreuve_id: int,
    body: EpreuveUpdate,
    db: Session = Depends(get_db),
):
    e = db.get(Epreuve, epreuve_id)
    if not e:
        raise HTTPException(status_code=404, detail="Epreuve not found")
    data = body.model_dump(exclude_none=True)
    # « — Aucune — » : une salle ou un surveillant envoyé à null est retiré (champ absent = inchangé)
    for champ in ("salle_id", "salle_preparation_id", "surveillant_id", "surveillant2_id"):
        if champ in body.model_fields_set and getattr(body, champ) is None:
            data[champ] = None
    # Un examinateur ne peut pas être dans deux salles au même moment
    from app.api.examinateurs import verifier_examinateurs_libres
    verifier_examinateurs_libres(db, e, [data.get("examinateur_id"), data.get("examinateur2_id")])
    # Changer la salle d'examen invalide toute validation antérieure du doublon — la
    # remise à True ne peut venir que d'une action "Valider" explicite (qui la passe elle-
    # même dans le payload), jamais implicitement au choix d'une salle dans la liste.
    if "salle_id" in data and "salle_verifiee" not in data:
        data["salle_verifiee"] = False
    for field, value in data.items():
        setattr(e, field, value)
    db.commit()
    return {"epreuve_id": e.id, "statut": e.statut, "matiere": e.matiere}


class AffectationGroupeeIn(BaseModel):
    """
    Même valeur appliquée à plusieurs épreuves en UNE requête (onglet Salles) — remplace
    l'envoi d'une requête par épreuve et par champ, qui saturait le navigateur
    (ERR_INSUFFICIENT_RESOURCES) dès quelques centaines de créneaux. Seuls les champs
    envoyés sont modifiés ; null retire l'affectation.
    """
    epreuve_ids: List[int] = Field(min_length=1, max_length=20000)
    salle_id: Optional[int] = None
    salle_preparation_id: Optional[int] = None
    surveillant_id: Optional[int] = None
    surveillant2_id: Optional[int] = None
    salle_verifiee: Optional[bool] = None


@router.post("/{planning_id}/epreuves/affecter-groupe")
def affecter_groupe(planning_id: int, body: AffectationGroupeeIn, request: Request, db: Session = Depends(get_db)):
    champs = {
        f: getattr(body, f)
        for f in ("salle_id", "salle_preparation_id", "surveillant_id", "surveillant2_id", "salle_verifiee")
        if f in body.model_fields_set
    }
    if not champs:
        raise HTTPException(status_code=422, detail="Aucun champ à modifier")
    if champs.get("salle_verifiee") is None:
        champs.pop("salle_verifiee", None)
    # Comme patch_epreuve : changer la salle d'examen annule la validation du doublon
    if "salle_id" in champs and "salle_verifiee" not in champs:
        champs["salle_verifiee"] = False
    epreuves = (
        db.query(Epreuve)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(DemiJournee.planning_id == planning_id, Epreuve.id.in_(set(body.epreuve_ids)))
        .all()
    )
    for e in epreuves:
        for champ, valeur in champs.items():
            setattr(e, champ, valeur)
    db.commit()
    noms = {"salle_id": "salle d'examen", "salle_preparation_id": "salle de préparation",
            "surveillant_id": "surveillant", "surveillant2_id": "2ᵉ surveillant"}
    vides = all(champs[f] is None for f in champs if f in noms)
    signaler_detail(request, (
        f"{'Retrait' if vides else 'Affectation'} ({', '.join(noms[f] for f in champs if f in noms) or 'validation des salles'}) "
        f"sur {len(epreuves)} épreuve(s)"
    ))
    return {"modifiees": len(epreuves)}


# ── Salles par défaut (par matière) ───────────────────────────────────────────

class SalleDefautIn(BaseModel):
    matiere: str
    # Rang du jury (1 = seul jury ou jury #1 d'une journée dédoublée), voir salles_defaut.py
    jury: int = 1
    salle_id: Optional[int] = None
    salle_preparation_id: Optional[int] = None
    surveillant_id: Optional[int] = None
    surveillant2_id: Optional[int] = None

class SalleDefautOut(BaseModel):
    matiere: str
    jury: int = 1
    salle_id: Optional[int] = None
    salle_intitule: Optional[str] = None
    salle_preparation_id: Optional[int] = None
    salle_preparation_intitule: Optional[str] = None
    surveillant_id: Optional[int] = None
    surveillant_nom: Optional[str] = None
    surveillant_prenom: Optional[str] = None
    surveillant2_id: Optional[int] = None
    surveillant2_nom: Optional[str] = None
    surveillant2_prenom: Optional[str] = None


@router.get("/{planning_id}/salle-defaults", response_model=List[SalleDefautOut])
def get_salle_defaults(planning_id: int, db: Session = Depends(get_db)):
    rows = (
        db.query(PlanningMatiereSalleDefaut).filter_by(planning_id=planning_id)
        .order_by(PlanningMatiereSalleDefaut.matiere, PlanningMatiereSalleDefaut.jury).all()
    )
    return [
        SalleDefautOut(
            matiere=r.matiere,
            jury=r.jury or 1,
            salle_id=r.salle_id,
            salle_intitule=r.salle.intitule if r.salle else None,
            salle_preparation_id=r.salle_preparation_id,
            salle_preparation_intitule=r.salle_preparation.intitule if r.salle_preparation else None,
            surveillant_id=r.surveillant_id,
            surveillant_nom=r.surveillant.nom if r.surveillant else None,
            surveillant_prenom=r.surveillant.prenom if r.surveillant else None,
            surveillant2_id=r.surveillant2_id,
            surveillant2_nom=r.surveillant2.nom if r.surveillant2 else None,
            surveillant2_prenom=r.surveillant2.prenom if r.surveillant2 else None,
        )
        for r in rows
    ]


@router.put("/{planning_id}/salle-defaults", response_model=List[SalleDefautOut])
def upsert_salle_defaults(
    planning_id: int,
    body: List[SalleDefautIn],
    db: Session = Depends(get_db),
):
    """Remplace entièrement les défauts de salles/surveillant pour ce planning (une ligne
    par matière et par jury ; un doublon matière + jury : la dernière ligne gagne)."""
    db.query(PlanningMatiereSalleDefaut).filter_by(planning_id=planning_id).delete()
    db.flush()
    lignes = {}
    for item in body:
        if item.matiere.strip():
            lignes[(item.matiere.strip(), max(1, item.jury))] = item
    for (matiere, jury), item in lignes.items():
        db.add(PlanningMatiereSalleDefaut(
            planning_id=planning_id,
            matiere=matiere,
            jury=jury,
            salle_id=item.salle_id,
            salle_preparation_id=item.salle_preparation_id,
            surveillant_id=item.surveillant_id,
            surveillant2_id=item.surveillant2_id,
        ))
    db.commit()
    return get_salle_defaults(planning_id, db)


class AppliquerDefautsIn(BaseModel):
    # Nouveau tableau des défauts : enregistré à la place de l'ancien avant application
    defauts: Optional[List[SalleDefautIn]] = None
    # False (défaut) : ne remplit que les champs vides — un changement fait à la main (salle
    # changée à la dernière minute) n'est jamais écrasé. True : remplace aussi les valeurs
    # déjà affectées (changement de salle pour toute la session).
    remplacer: bool = False


@router.post("/{planning_id}/salle-defaults/apply", status_code=200)
def apply_salle_defaults(
    planning_id: int,
    body: Optional[AppliquerDefautsIn] = None,
    db: Session = Depends(get_db),
):
    """
    Applique les salles et surveillants par défaut aux épreuves à venir du planning.

    Les épreuves déjà commencées ou passées ne sont jamais modifiées (historique). Sans
    `remplacer`, seuls les champs vides sont remplis : les affectations existantes, dont les
    changements de dernière minute faits à la main, sont gardées.

    Avec `defauts`, enregistre d'abord ce nouveau tableau. Une valeur remise à « Aucune »
    (présente avant, vide maintenant) est retirée des épreuves de la matière qui l'ont
    encore — celles affectées autrement, à la main, gardent leur valeur.

    `updated` = épreuves réellement modifiées (remplies ou vidées) ; `retirees` = dont
    vidées ; `gardees` = épreuves déjà affectées autrement, laissées telles quelles (sans
    `remplacer`) ; `passees` = épreuves passées non touchées ; `renseignes` = nombre de
    valeurs par défaut remplies.
    """
    # Clés (matière, rang du jury) : chaque jury d'une journée dédoublée a ses propres
    # défauts ; un jury sans ligne n'est pas touché (voir services/salles_defaut.py)
    from app.services.salles_defaut import CHAMPS as champs, defauts_par_jury, rangs_jury
    anciens = {
        cle: {c: getattr(r, c) for c in champs}
        for cle, r in defauts_par_jury(db, planning_id).items()
    }
    if body is not None and body.defauts is not None:
        upsert_salle_defaults(planning_id, body.defauts, db)
    defaults = defauts_par_jury(db, planning_id)
    renseignes = sum(1 for d in defaults.values() for c in champs if getattr(d, c) is not None)
    # Valeurs retirées du tableau : {(matière, jury): {champ: ancienne valeur}}
    retraits = {}
    for cle, vals in anciens.items():
        nouveau = defaults.get(cle)
        for c, v in vals.items():
            if v is not None and (nouveau is None or getattr(nouveau, c) is None):
                retraits.setdefault(cle, {})[c] = v

    remplacer = bool(body and body.remplacer)
    dates_dj = {
        dj.id: dj.date for dj in db.query(DemiJournee).filter_by(planning_id=planning_id).all()
    }
    toutes = db.query(Epreuve).filter(Epreuve.demi_journee_id.in_(list(dates_dj))).all()
    rangs = rangs_jury(db, planning_id, toutes)
    cle_de = lambda e: (e.matiere, rangs.get(e.id, 1))  # noqa: E731
    # Épreuves déjà commencées (heure de Paris) : jamais modifiées
    from zoneinfo import ZoneInfo
    maintenant = datetime.now(ZoneInfo("Europe/Paris")).replace(tzinfo=None)
    epreuves = [e for e in toutes if datetime.combine(dates_dj[e.demi_journee_id], e.heure_debut) > maintenant]
    passees = len(toutes) - len(epreuves)

    modifiees: set = set()
    videes: set = set()
    gardees: set = set()
    for e in epreuves:
        for c, ancienne in retraits.get(cle_de(e), {}).items():
            if getattr(e, c) == ancienne:
                setattr(e, c, None)
                videes.add(e.id)
                if c == "salle_id":
                    e.salle_verifiee = False
    modifiees |= videes
    if not renseignes:
        db.commit()
        return {"updated": len(modifiees), "retirees": len(videes), "gardees": 0,
                "passees": passees, "renseignes": 0}

    for e in epreuves:
        d = defaults.get(cle_de(e))
        if not d:
            continue
        for c in champs:
            valeur = getattr(d, c)
            actuelle = getattr(e, c)
            if valeur is None or actuelle == valeur:
                continue
            if actuelle is not None and not remplacer:
                gardees.add(e.id)  # affectée autrement (à la main) : on n'y touche pas
                continue
            setattr(e, c, valeur)
            modifiees.add(e.id)
            if c == "salle_id":
                e.salle_verifiee = False  # comme patch_epreuve

    db.commit()
    return {"updated": len(modifiees), "retirees": len(videes), "gardees": len(gardees - modifiees),
            "passees": passees, "renseignes": renseignes}


# ── Import / Export Excel ──────────────────────────────────────────────────────

@router.get("/{planning_id}/export")
def export_excel(planning_id: int, db: Session = Depends(get_db)):
    """Télécharge un fichier Excel avec toutes les épreuves du planning."""
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")
    xlsx_bytes = export_planning(db, planning_id)
    filename = f"planning_{planning_id}_{p.nom.replace(' ', '_')}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": content_disposition(filename)},
    )


@router.get("/template/import")
def download_template():
    """Télécharge un fichier Excel modèle pour l'import."""
    xlsx_bytes = export_template()
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="template_import.xlsx"'},
    )


@router.post("/{planning_id}/import")
async def import_excel(
    planning_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    """Importe des épreuves depuis un fichier Excel."""
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")
    if not file.filename or not file.filename.endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=422, detail="Le fichier doit être au format .xlsx")
    content = await file.read()
    result = import_epreuves(db, planning_id, content)
    return {"planning_id": planning_id, **result}


# ── Vue journée ───────────────────────────────────────────────────────────────

@router.get("/{planning_id}/day", response_model=DayViewOut)
def day_view(planning_id: int, date: Date = Query(...), db: Session = Depends(get_db)):
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")

    demi_journees = (
        db.query(DemiJournee)
        .filter_by(planning_id=planning_id, date=date)
        .order_by(DemiJournee.heure_debut)
        .all()
    )

    djs_out = []
    for dj in demi_journees:
        epreuves = (
            db.query(Epreuve)
            .filter_by(demi_journee_id=dj.id)
            .order_by(Epreuve.heure_debut)
            .all()
        )
        djs_out.append(
            DayDemiJourneeOut(
                id=dj.id,
                type=dj.type,
                heure_debut=dj.heure_debut,
                heure_fin=dj.heure_fin,
                journee_type_id=dj.journee_type_id,
                journee_type_nom=dj.journee_type_nom,
                gabarit_applique_le=dj.gabarit_applique_le.isoformat() + "Z" if dj.gabarit_applique_le else None,
                epreuves=[
                    DayEpreuveOut(
                        id=e.id,
                        matiere=e.matiere,
                        heure_debut=e.heure_debut,
                        heure_fin=e.heure_fin,
                        statut=e.statut,
                        candidat_id=e.candidat_id,
                        candidat_nom=e.candidat.nom if e.candidat else None,
                        candidat_prenom=e.candidat.prenom if e.candidat else None,
                        examinateur_id=e.examinateur_id,
                        examinateur_nom=e.examinateur.nom if e.examinateur else None,
                        examinateur_prenom=e.examinateur.prenom if e.examinateur else None,
                        examinateur2_nom=e.examinateur2.nom if e.examinateur2 else None,
                        examinateur2_prenom=e.examinateur2.prenom if e.examinateur2 else None,
                        surveillant_id=e.surveillant_id,
                        surveillant_nom=e.surveillant.nom if e.surveillant else None,
                        surveillant_prenom=e.surveillant.prenom if e.surveillant else None,
                        surveillant2_nom=e.surveillant2.nom if e.surveillant2 else None,
                        surveillant2_prenom=e.surveillant2.prenom if e.surveillant2 else None,
                        preparation_minutes=e.preparation_minutes,
                        salle_intitule=e.salle.intitule if e.salle else None,
                        salle_preparation_intitule=e.salle_preparation.intitule if e.salle_preparation else None,
                        planche_id=e.planche_id,
                        planche_nom=e.planche.nom if e.planche else None,
                        planche_couleur=e.planche.couleur if e.planche else None,
                        presence_le=e.presence_le.replace(tzinfo=timezone.utc).isoformat() if e.presence_le else None,
                        incident=e.incident,
                        incident_par=e.incident_par,
                    )
                    for e in epreuves
                ],
            )
        )

    return DayViewOut(planning_id=planning_id, date=date, demi_journees=djs_out)


@router.delete("/{planning_id}/day")
def delete_day(planning_id: int, date: Date = Query(...), db: Session = Depends(get_db)):
    """
    Supprime toutes les demi-journées (et leurs épreuves — cascade FK) d'une date donnée
    dans ce planning. Les épreuves déjà attribuées à un candidat sont supprimées avec le
    reste : leur inscription au triplet perd cette épreuve (mais pas les 2 autres, ni les
    notes déjà saisies, qui ne dépendent pas de l'épreuve). L'appelant est responsable
    d'avoir prévenu l'admin de cet impact avant d'appeler cette route.
    """
    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")

    demi_journees = db.query(DemiJournee).filter_by(planning_id=planning_id, date=date).all()
    epreuves_supprimees = sum(
        db.query(Epreuve).filter_by(demi_journee_id=dj.id).count() for dj in demi_journees
    )
    for dj in demi_journees:
        db.delete(dj)
    # Les candidats dont toutes les épreuves étaient sur cette journée perdent leur
    # inscription (sinon elle restait ACTIVE et vide → fiche/portail en erreur 500).
    annuler_inscriptions_orphelines(db)
    db.commit()
    return {
        "date": str(date),
        "demi_journees_supprimees": len(demi_journees),
        "epreuves_supprimees": epreuves_supprimees,
    }


# ── Tableau de bord ────────────────────────────────────────────────────────────

@router.get("/{planning_id}/dashboard")
def dashboard(planning_id: int, db: Session = Depends(get_db)):
    """Statistiques de pilotage d'un planning."""
    from datetime import date as Date
    from sqlalchemy import func as sqlfunc
    from app.models.candidat import Candidat
    from app.models.examinateur import Examinateur
    from app.models.examinateur_planning import ExaminateurPlanning

    p = db.get(Planning, planning_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planning not found")

    # Stats épreuves par statut
    statuts_rows = (
        db.query(Epreuve.statut, sqlfunc.count(Epreuve.id))
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(DemiJournee.planning_id == planning_id)
        .group_by(Epreuve.statut)
        .all()
    )
    statuts = {s: c for s, c in statuts_rows}
    total_epreuves = sum(statuts.values())
    attribuees = statuts.get("ATTRIBUEE", 0)
    libres = statuts.get("LIBRE", 0)

    # Stats par matière
    matieres_rows = (
        db.query(Epreuve.matiere, sqlfunc.count(Epreuve.id))
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(DemiJournee.planning_id == planning_id)
        .group_by(Epreuve.matiere)
        .order_by(sqlfunc.count(Epreuve.id).desc())
        .all()
    )
    by_matiere = [{"matiere": m, "count": c} for m, c in matieres_rows]

    # Stats par date
    dates_rows = (
        db.query(DemiJournee.date, sqlfunc.count(Epreuve.id))
        .join(Epreuve, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(DemiJournee.planning_id == planning_id)
        .group_by(DemiJournee.date)
        .order_by(DemiJournee.date)
        .all()
    )
    by_date = [{"date": str(d), "count": c} for d, c in dates_rows]

    # Candidats
    total_candidats = db.query(Candidat).filter_by(planning_id=planning_id).count()
    candidats_avec_epreuve = (
        db.query(sqlfunc.count(sqlfunc.distinct(Epreuve.candidat_id)))
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            DemiJournee.planning_id == planning_id,
            Epreuve.candidat_id.isnot(None),
        )
        .scalar()
    ) or 0

    # Examinateurs (via table de liaison ExaminateurPlanning)
    total_examinateurs = db.query(ExaminateurPlanning).filter_by(planning_id=planning_id).count()
    examinateurs_avec_epreuve = (
        db.query(sqlfunc.count(sqlfunc.distinct(Epreuve.examinateur_id)))
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            DemiJournee.planning_id == planning_id,
            Epreuve.examinateur_id.isnot(None),
        )
        .scalar()
    ) or 0

    taux_attribution = round(attribuees / total_epreuves * 100, 1) if total_epreuves else 0

    return {
        "planning_id": planning_id,
        "planning_nom": p.nom,
        "total_epreuves": total_epreuves,
        "by_statut": statuts,
        "taux_attribution": taux_attribution,
        "libres": libres,
        "attribuees": attribuees,
        "total_candidats": total_candidats,
        "candidats_avec_epreuve": candidats_avec_epreuve,
        "total_examinateurs": total_examinateurs,
        "examinateurs_avec_epreuve": examinateurs_avec_epreuve,
        "by_matiere": by_matiere,
        "by_date": by_date,
    }

