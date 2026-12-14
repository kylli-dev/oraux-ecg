from datetime import datetime
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session
from app.core.admin_guard import require_admin
from app.core.auth import hash_password
from app.core import mot_de_passe
from app.services.email import send_credentials_examinateur
from app.db.deps import get_db
from app.models.examinateur import Examinateur
from app.models.examinateur_indisponibilite import ExaminateurIndisponibilite
from app.models.examinateur_planning import ExaminateurPlanning
from app.models.epreuve import Epreuve
from app.models.demi_journee import DemiJournee
from app.models.planning import Planning
from app.schemas.examinateur import (
    ExaminateurCreate, ExaminateurCreatedOut, ExaminateurOut, ExaminateurUpdate, AssignerExaminateurIn,
    IndisponibiliteCreate, IndisponibiliteUpdate, IndisponibiliteOut,
    AssignBulkIn, AssignBulkOut, ConflictItem,
)

router = APIRouter(
    prefix="/admin/examinateurs",
    tags=["examinateurs"],
    dependencies=[Depends(require_admin)],
)


# ── CRUD Examinateurs ─────────────────────────────────────────────────────────

@router.get("/", response_model=List[ExaminateurOut])
def list_examinateurs(planning_id: Optional[int] = None, db: Session = Depends(get_db)):
    examinateurs = db.query(Examinateur).order_by(Examinateur.nom, Examinateur.prenom).all()
    if not planning_id:
        return examinateurs
    # Enrichit chaque examinateur avec son statut pour ce planning
    liens = {
        ep.examinateur_id: ep.actif
        for ep in db.query(ExaminateurPlanning).filter_by(planning_id=planning_id).all()
    }
    result = []
    for ex in examinateurs:
        out = ExaminateurOut.model_validate(ex)
        out.actif_planning = liens.get(ex.id)  # None si non associé
        result.append(out)
    return result


def _gen_password() -> str:
    return mot_de_passe.generer()


def _identifiants_out(ex: Examinateur, plain_pwd: str, email_sent: bool) -> ExaminateurCreatedOut:
    return ExaminateurCreatedOut(
        **ExaminateurOut.model_validate(ex).model_dump(), plain_password=plain_pwd, email_sent=email_sent,
    )


def _verifier_email_libre(db: Session, email: Optional[str], sauf_id: Optional[int] = None) -> None:
    """L'e-mail sert d'identifiant de connexion (espace examinateur) : deux examinateurs
    avec la même adresse, seul le premier trouvé pourrait se connecter."""
    if not email or not email.strip():
        return
    from sqlalchemy import func
    q = db.query(Examinateur.id, Examinateur.nom, Examinateur.prenom).filter(
        func.lower(Examinateur.email) == email.strip().lower()
    )
    if sauf_id is not None:
        q = q.filter(Examinateur.id != sauf_id)
    autre = q.first()
    if autre:
        raise HTTPException(
            status_code=409,
            detail=f"Cette adresse e-mail est déjà celle de {autre.prenom} {autre.nom}. "
                   "Chaque examinateur se connecte avec sa propre adresse.",
        )


@router.post("/", response_model=ExaminateurCreatedOut, status_code=201)
def create_examinateur(body: ExaminateurCreate, db: Session = Depends(get_db)):
    """
    Crée un examinateur, génère un mot de passe provisoire et lui envoie ses identifiants
    par email (même logique que les surveillants). Le mot de passe est aussi renvoyé en
    clair pour affichage admin.
    """
    _verifier_email_libre(db, body.email)
    data = body.model_dump()
    matieres = data.pop("matieres")
    ex = Examinateur(**data)
    ex.matieres = matieres
    plain_pwd = _gen_password()
    ex.password_hash = hash_password(plain_pwd, rounds=4)
    ex.mot_de_passe_provisoire = True
    db.add(ex)
    db.commit()
    db.refresh(ex)
    email_sent = send_credentials_examinateur(
        to_email=ex.email, prenom=ex.prenom, nom=ex.nom, login=ex.email, plain_password=plain_pwd, db=db,
    )
    return _identifiants_out(ex, plain_pwd, email_sent)


@router.post("/{examinateur_id}/envoyer-identifiants", response_model=ExaminateurCreatedOut)
def envoyer_identifiants(examinateur_id: int, db: Session = Depends(get_db)):
    """Génère un nouveau mot de passe provisoire et l'envoie par email."""
    ex = db.get(Examinateur, examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur not found")
    plain_pwd = _gen_password()
    ex.password_hash = hash_password(plain_pwd, rounds=4)
    ex.mot_de_passe_provisoire = True
    ex.reset_token = None
    ex.reset_token_expires_at = None
    db.commit()
    db.refresh(ex)
    email_sent = send_credentials_examinateur(
        to_email=ex.email, prenom=ex.prenom, nom=ex.nom, login=ex.email, plain_password=plain_pwd, db=db,
    )
    return _identifiants_out(ex, plain_pwd, email_sent)


@router.get("/{examinateur_id}", response_model=ExaminateurOut)
def get_examinateur(examinateur_id: int, db: Session = Depends(get_db)):
    ex = db.get(Examinateur, examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur not found")
    return ex


@router.put("/{examinateur_id}", response_model=ExaminateurOut)
def update_examinateur(examinateur_id: int, body: ExaminateurUpdate, db: Session = Depends(get_db)):
    ex = db.get(Examinateur, examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur not found")
    data = body.model_dump(exclude_none=True)
    if "email" in data:
        _verifier_email_libre(db, data["email"], sauf_id=ex.id)
    if "matieres" in data:
        ex.matieres = data.pop("matieres")
    for field, value in data.items():
        setattr(ex, field, value)
    db.commit()
    db.refresh(ex)
    return ex


@router.patch("/{examinateur_id}/plannings/{planning_id}", response_model=ExaminateurOut)
def set_actif_planning(examinateur_id: int, planning_id: int, body: dict, db: Session = Depends(get_db)):
    """Crée ou met à jour l'association examinateur ↔ planning avec le flag actif."""
    ex = db.get(Examinateur, examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur not found")
    actif = bool(body.get("actif", True))
    lien = db.query(ExaminateurPlanning).filter_by(
        examinateur_id=examinateur_id, planning_id=planning_id
    ).first()
    if lien:
        lien.actif = actif
    else:
        lien = ExaminateurPlanning(examinateur_id=examinateur_id, planning_id=planning_id, actif=actif)
        db.add(lien)
    db.commit()
    db.refresh(ex)
    out = ExaminateurOut.model_validate(ex)
    out.actif_planning = actif
    return out


def _supprimer_examinateur(db: Session, ex: Examinateur) -> None:
    db.query(Epreuve).filter_by(examinateur_id=ex.id).update({"examinateur_id": None})
    db.query(Epreuve).filter_by(examinateur2_id=ex.id).update({"examinateur2_id": None})
    db.delete(ex)


class SelectionIds(BaseModel):
    ids: List[int]


@router.post("/supprimer-selection")
def supprimer_selection(body: SelectionIds, db: Session = Depends(get_db)):
    """Supprime plusieurs examinateurs en une fois (cases cochées dans la liste)."""
    exs = db.query(Examinateur).filter(Examinateur.id.in_(body.ids)).all()
    for ex in exs:
        _supprimer_examinateur(db, ex)
    db.commit()
    return {"deleted": len(exs)}


@router.delete("/{examinateur_id}", status_code=204)
def delete_examinateur(examinateur_id: int, db: Session = Depends(get_db)):
    ex = db.get(Examinateur, examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur not found")
    _supprimer_examinateur(db, ex)
    db.commit()


# ── Affectation épreuve ───────────────────────────────────────────────────────

def _epreuve_au_meme_moment(db: Session, examinateur_id: int, e: Epreuve, dj: DemiJournee) -> Optional[Epreuve]:
    """
    Autre épreuve (tous plannings confondus) où cet examinateur est déjà affecté, le même
    jour, à un horaire qui chevauche celui de `e` — il ne peut pas être dans deux salles à
    la fois. None si aucune.
    """
    return (
        db.query(Epreuve)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            DemiJournee.date == dj.date,
            Epreuve.id != e.id,
            or_(Epreuve.examinateur_id == examinateur_id, Epreuve.examinateur2_id == examinateur_id),
            Epreuve.heure_debut < e.heure_fin,
            Epreuve.heure_fin > e.heure_debut,
        )
        .first()
    )


def _message_meme_moment(autre: Epreuve, db: Optional[Session] = None, planning_id: Optional[int] = None) -> str:
    """Raison d'un refus ; nomme le planning de l'autre épreuve quand ce n'est pas `planning_id`
    (l'écran d'affectation n'affiche qu'un planning)."""
    salle = f", salle {autre.salle.intitule}" if autre.salle else ""
    ailleurs = ""
    if db is not None:
        dj = db.get(DemiJournee, autre.demi_journee_id)
        if dj and dj.planning_id != planning_id:
            pl = db.get(Planning, dj.planning_id)
            ailleurs = f" — planning « {pl.nom} »" if pl else " — autre planning"
    return (
        f"Déjà examinateur à cette heure : {autre.matiere} "
        f"{str(autre.heure_debut)[:5]}–{str(autre.heure_fin)[:5]}{salle}{ailleurs}"
    )


def verifier_examinateurs_libres(db: Session, e: Epreuve, examinateur_ids) -> None:
    """409 si l'un des examinateurs (ids non nuls) est déjà affecté ailleurs au même moment.
    À appeler AVANT de modifier l'épreuve (ses horaires actuels font foi)."""
    dj = db.get(DemiJournee, e.demi_journee_id)
    if dj is None:
        return
    for ex_id in {i for i in examinateur_ids if i}:
        if ex_id in (e.examinateur_id, e.examinateur2_id):
            continue  # déjà affecté à cette épreuve : rien de nouveau
        autre = _epreuve_au_meme_moment(db, ex_id, e, dj)
        if autre is not None:
            ex = db.get(Examinateur, ex_id)
            nom = f"{ex.prenom} {ex.nom}" if ex else "Cet examinateur"
            raise HTTPException(status_code=409, detail=f"{nom} — {_message_meme_moment(autre, db, dj.planning_id)}.")


@router.post("/epreuves/{epreuve_id}/assigner")
def assigner_examinateur(epreuve_id: int, body: AssignerExaminateurIn, db: Session = Depends(get_db)):
    e = db.get(Epreuve, epreuve_id)
    if not e:
        raise HTTPException(status_code=404, detail="Epreuve not found")
    if body.examinateur_id is None:
        # Deassign from specified slot
        if body.slot == 2:
            e.examinateur2_id = None
        else:
            e.examinateur_id = None
    else:
        ex = db.get(Examinateur, body.examinateur_id)
        if not ex:
            raise HTTPException(status_code=404, detail="Examinateur not found")
        dj = db.get(DemiJournee, e.demi_journee_id)
        autre = _epreuve_au_meme_moment(db, body.examinateur_id, e, dj) if dj else None
        if autre is not None:
            raise HTTPException(status_code=409, detail=f"{ex.prenom} {ex.nom} — {_message_meme_moment(autre, db, dj.planning_id)}.")
        if body.slot == 2:
            e.examinateur2_id = body.examinateur_id
        else:
            e.examinateur_id = body.examinateur_id
    db.commit()
    return {"epreuve_id": epreuve_id, "examinateur_id": e.examinateur_id, "examinateur2_id": e.examinateur2_id}


class DesaffecterBulkIn(BaseModel):
    epreuve_ids: List[int] = Field(min_length=1, max_length=2000)
    # Retirer seulement cet examinateur (1er ou 2nd) ; None = retirer les deux examinateurs
    examinateur_id: Optional[int] = None


@router.post("/desaffecter-bulk")
def desaffecter_bulk(body: DesaffecterBulkIn, db: Session = Depends(get_db)):
    """Retire des épreuves sélectionnées un examinateur précis, ou tous leurs examinateurs.
    Retourne le nombre d'épreuves modifiées."""
    modifiees = 0
    for e in db.query(Epreuve).filter(Epreuve.id.in_(body.epreuve_ids)).all():
        avant = (e.examinateur_id, e.examinateur2_id)
        if body.examinateur_id is None:
            e.examinateur_id = e.examinateur2_id = None
        else:
            if e.examinateur_id == body.examinateur_id:
                e.examinateur_id = None
            if e.examinateur2_id == body.examinateur_id:
                e.examinateur2_id = None
        if (e.examinateur_id, e.examinateur2_id) != avant:
            modifiees += 1
    db.commit()
    return {"retirees": modifiees}


@router.post("/assign-bulk", response_model=AssignBulkOut)
def assign_bulk(body: AssignBulkIn, db: Session = Depends(get_db)):
    """Affecte un examinateur à plusieurs épreuves en vérifiant ses indisponibilités."""
    ex = db.get(Examinateur, body.examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur not found")

    indispos = (
        db.query(ExaminateurIndisponibilite)
        .filter_by(examinateur_id=body.examinateur_id)
        .all()
    )

    assigned = []
    conflicts = []

    for epreuve_id in body.epreuve_ids:
        e = db.get(Epreuve, epreuve_id)
        if not e:
            continue
        dj = db.get(DemiJournee, e.demi_journee_id)
        if not dj:
            continue

        exam_start = datetime.combine(dj.date, e.heure_debut)
        exam_end = datetime.combine(dj.date, e.heure_fin)
        heure_str = f"{str(e.heure_debut)[:5]}–{str(e.heure_fin)[:5]}"
        date_str = str(dj.date)

        # Check indisponibilité
        conflict_found = False
        for ind in indispos:
            if exam_start < ind.fin and exam_end > ind.debut:
                conflicts.append(ConflictItem(
                    epreuve_id=epreuve_id,
                    reason="Indisponibilité",
                    date=date_str,
                    heure=heure_str,
                ))
                conflict_found = True
                break
        if conflict_found:
            continue

        # Already assigned to this examiner (either slot)
        if e.examinateur_id == body.examinateur_id or e.examinateur2_id == body.examinateur_id:
            assigned.append(epreuve_id)
            continue

        # Déjà affecté ailleurs au même moment (autre salle) — y compris par une épreuve
        # affectée plus haut dans ce même lot (l'autoflush la rend visible à la requête)
        autre = _epreuve_au_meme_moment(db, body.examinateur_id, e, dj)
        if autre is not None:
            conflicts.append(ConflictItem(
                epreuve_id=epreuve_id,
                reason=_message_meme_moment(autre, db, dj.planning_id),
                date=date_str,
                heure=heure_str,
            ))
            continue

        # Assign to available slot
        if e.examinateur_id is None:
            e.examinateur_id = body.examinateur_id
            assigned.append(epreuve_id)
        elif e.examinateur2_id is None:
            e.examinateur2_id = body.examinateur_id
            assigned.append(epreuve_id)
        else:
            conflicts.append(ConflictItem(
                epreuve_id=epreuve_id,
                reason="Créneau complet",
                date=date_str,
                heure=heure_str,
            ))

    db.commit()
    return AssignBulkOut(assigned=assigned, conflicts=conflicts)


@router.get("/{examinateur_id}/occupations")
def occupations(examinateur_id: int, hors_planning: Optional[int] = None, db: Session = Depends(get_db)):
    """Épreuves où l'examinateur est affecté (1er ou 2nd), tous plannings sauf `hors_planning` :
    l'écran d'affectation, qui ne charge qu'un planning, s'en sert pour griser à l'avance les
    créneaux qu'il ne peut pas prendre (même règle que _epreuve_au_meme_moment)."""
    q = (
        db.query(Epreuve, DemiJournee.date, DemiJournee.planning_id)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            or_(Epreuve.examinateur_id == examinateur_id, Epreuve.examinateur2_id == examinateur_id),
        )
    )
    if hors_planning is not None:
        q = q.filter(DemiJournee.planning_id != hors_planning)
    rows = q.all()
    noms = {p.id: p.nom for p in db.query(Planning).filter(Planning.id.in_({r[2] for r in rows})).all()} if rows else {}
    return [
        {
            "id": e.id, "date": d.isoformat(), "heure_debut": str(e.heure_debut)[:5], "heure_fin": str(e.heure_fin)[:5],
            "matiere": e.matiere, "salle_intitule": e.salle.intitule if e.salle else None,
            "planning_id": pid, "planning_nom": noms.get(pid),
        }
        for e, d, pid in rows
    ]


# ── Remplacement d'un examinateur sur une journée ─────────────────────────────

def _maintenant_paris() -> datetime:
    from zoneinfo import ZoneInfo
    return datetime.now(tz=ZoneInfo("Europe/Paris")).replace(tzinfo=None)


def _epreuves_a_remplacer(db: Session, examinateur_id: int, jour, planning_id: int) -> List[Epreuve]:
    """Épreuves de l'examinateur ce jour-là dans ce planning, pas encore terminées."""
    eps = (
        db.query(Epreuve)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            DemiJournee.date == jour,
            DemiJournee.planning_id == planning_id,
            or_(Epreuve.examinateur_id == examinateur_id, Epreuve.examinateur2_id == examinateur_id),
        )
        .order_by(Epreuve.heure_debut, Epreuve.id)
        .all()
    )
    maintenant = _maintenant_paris()
    return [e for e in eps if datetime.combine(jour, e.heure_fin) > maintenant]


def _empechements(db: Session, candidat: Examinateur, jour, eps: List[Epreuve]) -> List[str]:
    """Raisons pour lesquelles `candidat` ne peut pas reprendre ces épreuves (vide = possible)."""
    raisons: List[str] = []
    ids = {e.id for e in eps}
    indispos = db.query(ExaminateurIndisponibilite).filter_by(examinateur_id=candidat.id).all()
    occupees = (
        db.query(Epreuve)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            DemiJournee.date == jour,
            or_(Epreuve.examinateur_id == candidat.id, Epreuve.examinateur2_id == candidat.id),
        )
        .all()
    )
    for e in eps:
        debut, fin = datetime.combine(jour, e.heure_debut), datetime.combine(jour, e.heure_fin)
        h = f"{str(e.heure_debut)[:5]}–{str(e.heure_fin)[:5]}"
        if any(debut < i.fin and fin > i.debut for i in indispos):
            raisons.append(f"indisponible à {h}")
            continue
        autre = next((o for o in occupees if o.id not in ids
                      and o.heure_debut < e.heure_fin and o.heure_fin > e.heure_debut), None)
        if autre is not None:
            raisons.append(f"déjà examinateur à {h} ({autre.matiere}"
                           f"{', salle ' + autre.salle.intitule if autre.salle else ''})")
    # Dédoublé avec l'absent sur une même épreuve : le remplaçant y serait deux fois
    if any(candidat.id in (e.examinateur_id, e.examinateur2_id) for e in eps):
        raisons.append("déjà dans le même jury ce jour-là")
    return sorted(set(raisons), key=raisons.index)


@router.get("/{examinateur_id}/remplacants")
def remplacants(examinateur_id: int, date: str, planning_id: int, db: Session = Depends(get_db)):
    """
    Remplaçants possibles d'un examinateur pour une journée : examinateurs actifs qui
    enseignent TOUTES les matières de ses épreuves restantes ce jour-là. Pour chacun, ce qui
    l'empêche de les reprendre (indisponibilité, autre épreuve au même moment) — liste vide =
    libre et disponible —, s'il est rattaché au planning et les conflits d'établissement
    (même UAI qu'un candidat) à signaler.
    """
    from datetime import date as _date
    from app.models.candidat import Candidat
    ex = db.get(Examinateur, examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur introuvable")
    jour = _date.fromisoformat(date)
    eps = _epreuves_a_remplacer(db, examinateur_id, jour, planning_id)
    matieres = sorted({e.matiere for e in eps})
    voulues = {m.strip().upper() for m in matieres}
    uai_candidats = {}
    for e in eps:
        if e.candidat_id:
            c = db.get(Candidat, e.candidat_id)
            if c and c.code_uai:
                uai_candidats.setdefault(c.code_uai.strip().upper(), []).append(f"{c.prenom} {c.nom}")
    rattaches = {
        r.examinateur_id: r.actif
        for r in db.query(ExaminateurPlanning).filter_by(planning_id=planning_id).all()
    }
    propositions = []
    if voulues:
        for c in db.query(Examinateur).filter(Examinateur.actif.is_(True), Examinateur.id != examinateur_id).all():
            if not voulues <= {m.strip().upper() for m in c.matieres}:
                continue
            uai = (c.code_uai or "").strip().upper()
            propositions.append({
                "id": c.id, "nom": c.nom, "prenom": c.prenom, "matieres": c.matieres,
                "empechements": _empechements(db, c, jour, eps),
                "rattache": rattaches.get(c.id),  # True actif, False inactif, None non associé
                "conflits_etablissement": uai_candidats.get(uai, []) if uai else [],
            })
    propositions.sort(key=lambda p: (bool(p["empechements"]), p["rattache"] is not True,
                                     bool(p["conflits_etablissement"]), p["nom"], p["prenom"]))
    return {
        "epreuves": [
            {"id": e.id, "matiere": e.matiere, "heure_debut": str(e.heure_debut)[:5],
             "heure_fin": str(e.heure_fin)[:5], "salle_intitule": e.salle.intitule if e.salle else None,
             "avec_candidat": e.candidat_id is not None}
            for e in eps
        ],
        "matieres": matieres,
        "remplacants": propositions,
    }


class RemplacerIn(BaseModel):
    date: str
    planning_id: int
    remplacant_id: int


@router.post("/{examinateur_id}/remplacer")
def remplacer(examinateur_id: int, body: RemplacerIn, db: Session = Depends(get_db)):
    """Réaffecte en une fois à `remplacant_id` toutes les épreuves restantes de l'examinateur
    ce jour-là (dans ce planning), à la même place (1er ou 2nd examinateur). Tout ou rien :
    refus (409) si le remplaçant ne peut pas reprendre l'une d'elles."""
    from datetime import date as _date
    jour = _date.fromisoformat(body.date)
    rempl = db.get(Examinateur, body.remplacant_id)
    if not rempl or not rempl.actif:
        raise HTTPException(status_code=404, detail="Remplaçant introuvable ou inactif")
    if rempl.id == examinateur_id:
        raise HTTPException(status_code=400, detail="Choisissez un autre examinateur")
    eps = _epreuves_a_remplacer(db, examinateur_id, jour, body.planning_id)
    if not eps:
        raise HTTPException(status_code=404, detail="Aucune épreuve à remplacer ce jour-là")
    raisons = _empechements(db, rempl, jour, eps)
    if raisons:
        raise HTTPException(status_code=409, detail=f"{rempl.prenom} {rempl.nom} ne peut pas reprendre ces épreuves : {' ; '.join(raisons)}.")
    for e in eps:
        if e.examinateur_id == examinateur_id:
            e.examinateur_id = rempl.id
        if e.examinateur2_id == examinateur_id:
            e.examinateur2_id = rempl.id
    db.commit()
    return {"remplacees": len(eps)}


# ── Indisponibilités ──────────────────────────────────────────────────────────

@router.get("/{examinateur_id}/indisponibilites", response_model=List[IndisponibiliteOut])
def list_indisponibilites(examinateur_id: int, db: Session = Depends(get_db)):
    ex = db.get(Examinateur, examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur not found")
    return (
        db.query(ExaminateurIndisponibilite)
        .filter_by(examinateur_id=examinateur_id)
        .order_by(ExaminateurIndisponibilite.debut)
        .all()
    )


@router.post("/{examinateur_id}/indisponibilites", response_model=IndisponibiliteOut, status_code=201)
def create_indisponibilite(
    examinateur_id: int, body: IndisponibiliteCreate, db: Session = Depends(get_db)
):
    ex = db.get(Examinateur, examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur not found")
    if body.fin <= body.debut:
        raise HTTPException(status_code=422, detail="La date de fin doit être après la date de début.")
    indispo = ExaminateurIndisponibilite(examinateur_id=examinateur_id, **body.model_dump())
    db.add(indispo)
    db.commit()
    db.refresh(indispo)
    return indispo


@router.put("/{examinateur_id}/indisponibilites/{indispo_id}", response_model=IndisponibiliteOut)
def update_indisponibilite(
    examinateur_id: int, indispo_id: int, body: IndisponibiliteUpdate, db: Session = Depends(get_db)
):
    indispo = db.get(ExaminateurIndisponibilite, indispo_id)
    if not indispo or indispo.examinateur_id != examinateur_id:
        raise HTTPException(status_code=404, detail="Indisponibilité introuvable")
    for field, value in body.model_dump(exclude_none=True).items():
        setattr(indispo, field, value)
    if indispo.fin <= indispo.debut:
        raise HTTPException(status_code=422, detail="La date de fin doit être après la date de début.")
    db.commit()
    db.refresh(indispo)
    return indispo


@router.delete("/{examinateur_id}/indisponibilites/{indispo_id}", status_code=204)
def delete_indisponibilite(
    examinateur_id: int, indispo_id: int, db: Session = Depends(get_db)
):
    indispo = db.get(ExaminateurIndisponibilite, indispo_id)
    if not indispo or indispo.examinateur_id != examinateur_id:
        raise HTTPException(status_code=404, detail="Indisponibilité introuvable")
    db.delete(indispo)
    db.commit()


# ── Export du planning d'un examinateur (depuis l'admin) ──────────────────────

@router.get("/{examinateur_id}/planning-export")
def export_planning_examinateur(
    examinateur_id: int,
    format: str = "pdf",
    planning_id: Optional[int] = None,
    date: Optional[str] = None,
    inclure_sans_candidat: bool = True,
    matiere: Optional[str] = None,
    heure: Optional[str] = None,
    candidat: Optional[str] = None,  # "avec" / "sans" : créneaux avec ou sans candidat
    recherche_candidat: Optional[str] = None,
    recherche_examinateur: Optional[str] = None,
    db: Session = Depends(get_db),
):
    """
    Planning d'un examinateur en PDF ou Excel, généré depuis l'admin — mêmes documents que
    ceux de l'espace examinateur. Par défaut, inclut aussi les créneaux sans candidat (vue
    d'organisation complète), et peut se limiter à un planning et/ou une journée.
    """
    from datetime import date as _date
    from app.api.examinateur_portal import exporter_planning_excel, exporter_planning_pdf

    ex = db.get(Examinateur, examinateur_id)
    if not ex:
        raise HTTPException(status_code=404, detail="Examinateur introuvable")
    jour = None
    if date:
        try:
            jour = _date.fromisoformat(date)
        except ValueError:
            raise HTTPException(status_code=422, detail="Date invalide (format AAAA-MM-JJ)")
    # Mêmes filtres que la liste des créneaux de la fiche (l'export suit l'affichage)
    import unicodedata

    def _mots(t: Optional[str]) -> list:
        t = unicodedata.normalize("NFD", t or "").encode("ascii", "ignore").decode().lower()
        return t.split()

    mots_cand, mots_exam = _mots(recherche_candidat), _mots(recherche_examinateur)
    nom_ex = f"{ex.prenom or ''} {ex.nom or ''}"

    def garder(ep) -> bool:
        if matiere and ep.matiere != matiere:
            return False
        if heure and ep.heure_debut[:5] != heure[:5]:
            return False
        if candidat == "avec" and not ep.candidat_id:
            return False
        if candidat == "sans" and ep.candidat_id:
            return False
        if mots_cand:
            texte = " ".join(_mots(f"{ep.candidat_nom or ''} {ep.candidat_prenom or ''}"))
            if not all(m in texte for m in mots_cand):
                return False
        if mots_exam:
            texte = " ".join(_mots(f"{nom_ex} {ep.co_examinateur or ''}"))
            if not all(m in texte for m in mots_exam):
                return False
        return True

    if candidat == "sans":
        inclure_sans_candidat = True
    if format == "xlsx":
        return exporter_planning_excel(ex, db, jour, inclure_sans_candidat, planning_id, garder)
    if format == "pdf":
        return exporter_planning_pdf(ex, db, jour, inclure_sans_candidat, planning_id, garder)
    raise HTTPException(status_code=422, detail="format doit valoir pdf ou xlsx")
