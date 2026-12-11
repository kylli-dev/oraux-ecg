"""
Portail surveillant : accès via code_acces, consultation planning, marquage absences.
"""
import io
import json
from datetime import date as Date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from typing import List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Security, Request
from app.core import limitation
from app.core import mot_de_passe
from app.core.captcha import verifier_captcha
from app.services.monitoring import signaler_acteur
from fastapi.responses import Response, StreamingResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jwt import PyJWTError as JWTError
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session, aliased

from app.core.auth import (
    create_surveillant_token,
    decode_surveillant_token,
    generate_reset_token,
    hash_password,
    reset_token_expiry,
    verify_password,
    RESET_TOKEN_EXPIRE_MINUTES,
)
from app.db.deps import get_db
from app.models.surveillant import Surveillant
from app.models.epreuve import Epreuve
from app.models.demi_journee import DemiJournee
from app.models.candidat import Candidat
from app.models.salle import Salle
from app.models.planche import Planche
from app.models.examinateur import Examinateur
from app.models.message_type import MessageType
from app.services.notifications import notifier_admins
from app.core.telechargement import content_disposition
from zoneinfo import ZoneInfo

PARIS = ZoneInfo("Europe/Paris")

router = APIRouter(prefix="/surveillant", tags=["surveillant-portal"])

_bearer = HTTPBearer()


# ── Guard ─────────────────────────────────────────────────────────────────────

def get_current_surveillant(
    credentials: HTTPAuthorizationCredentials = Security(_bearer),
    db: Session = Depends(get_db),
) -> Surveillant:
    try:
        sid = decode_surveillant_token(credentials.credentials)
    except JWTError:
        raise HTTPException(status_code=401, detail="Token invalide ou expiré")
    s = db.get(Surveillant, sid)
    if not s:
        raise HTTPException(status_code=401, detail="Surveillant introuvable")
    return s


# ── Schemas ───────────────────────────────────────────────────────────────────

class LoginIn(BaseModel):
    email: str
    password: str
    captcha: Optional[str] = None


class LoginOut(BaseModel):
    access_token: str


class SurveillantMe(BaseModel):
    id: int
    nom: str
    prenom: str
    email: str
    mot_de_passe_provisoire: bool = False


class EpreuveSurveillant(BaseModel):
    id: int
    date: Date
    matiere: str
    heure_debut: str
    heure_fin: str
    preparation_minutes: Optional[int] = None
    statut: str
    candidat_id: Optional[int] = None
    candidat_nom: Optional[str] = None
    candidat_prenom: Optional[str] = None
    salle_intitule: Optional[str] = None
    salle_preparation_intitule: Optional[str] = None
    planche_nom: Optional[str] = None
    examinateur_nom: Optional[str] = None
    examinateur_prenom: Optional[str] = None
    presence_le: Optional[str] = None  # heure d'arrivée pointée (ISO UTC), None si pas pointé
    incident: Optional[str] = None
    incident_le: Optional[str] = None  # ISO UTC
    # Créneau à deux surveillants : rôle de la personne connectée et nom de son binôme
    est_second_surveillant: bool = False
    co_surveillant: Optional[str] = None


def _de_ce_surveillant(s: Surveillant):
    """Créneaux où il est 1er OU 2e surveillant."""
    return or_(Epreuve.surveillant_id == s.id, Epreuve.surveillant2_id == s.id)


def _lui_est_affectee(ep, s: Surveillant) -> bool:
    return bool(ep) and s.id in (ep.surveillant_id, ep.surveillant2_id)


_PARIS = ZoneInfo("Europe/Paris")


def _verifier_epreuve_commencee(ep: Epreuve, db: Session) -> None:
    """Pas de pointage (présent ou absent) avant le début de l'épreuve, comme pour la note
    côté examinateur. Le début, pour le candidat, est l'entrée en préparation s'il y en a
    une (heure de début moins la préparation), heure de Paris."""
    dj = db.get(DemiJournee, ep.demi_journee_id)
    if dj is None:
        return
    debut = datetime.combine(dj.date, ep.heure_debut, tzinfo=_PARIS) - timedelta(
        minutes=ep.preparation_minutes or 0
    )
    if datetime.now(tz=_PARIS) < debut:
        raise HTTPException(
            status_code=403,
            detail=f"La présence pourra être pointée à partir du début de l'épreuve, "
                   f"le {debut.strftime('%d/%m/%Y')} à {debut.strftime('%H:%M')}.",
        )


class IncidentIn(BaseModel):
    texte: str = Field(default="", max_length=1000)  # vide = retirer l'incident


def _iso_utc(dt) -> Optional[str]:
    return dt.replace(tzinfo=timezone.utc).isoformat() if dt else None


# ── Routes ────────────────────────────────────────────────────────────────────

@router.post("/login", response_model=LoginOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    cles = limitation.cles_connexion("surveillant", body.email, request)
    limitation.verifier(cles)
    verifier_captcha(body.captcha)
    s = db.query(Surveillant).filter(
        Surveillant.email == body.email.strip().lower()
    ).first()
    if not s or not s.password_hash or not verify_password(body.password, s.password_hash):
        limitation.echec(cles, "Email ou mot de passe incorrect.")
    limitation.effacer(cles[0][0])
    mot_de_passe.refuser_si_provisoire_expire(s)
    signaler_acteur(request, "surveillant", s.id)
    return LoginOut(access_token=create_surveillant_token(s.id))


# ── Mot de passe (comme les espaces candidat et examinateur) ──────────────────

class SurvMotDePasseOublieIn(BaseModel):
    email: str
    captcha: Optional[str] = None


class SurvReinitialiserIn(BaseModel):
    token: str
    new_password: str


class SurvChangerMotDePasseIn(BaseModel):
    current_password: str
    new_password: str


@router.post("/forgot-password", status_code=204)
def surveillant_mot_de_passe_oublie(
    body: SurvMotDePasseOublieIn, request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db),
):
    """Envoie un lien de réinitialisation (réponse toujours 204, envoi en tâche de fond)."""
    cles = limitation.cles_connexion("surveillant-mdp", body.email, request)
    limitation.verifier(cles)
    verifier_captcha(body.captcha)
    limitation.noter(cles)
    from sqlalchemy import func as _func
    from app.services.email import build_reset_password_candidat, send_reset_password_candidat
    saisie = body.email.strip().lower()
    if not saisie:
        return
    s = db.query(Surveillant).filter(_func.lower(Surveillant.email) == saisie).first()
    if s and s.email:
        s.reset_token = generate_reset_token()
        s.reset_token_expires_at = reset_token_expiry()
        sujet, corps, url = build_reset_password_candidat(
            s.prenom, s.nom, s.email, s.reset_token, RESET_TOKEN_EXPIRE_MINUTES, db=db, espace="surveillant",
        )
        background_tasks.add_task(send_reset_password_candidat, s.email, s.email, sujet, corps, url)
        db.commit()


@router.post("/reset-password", status_code=204)
def surveillant_reinitialiser(body: SurvReinitialiserIn, db: Session = Depends(get_db)):
    """Définit le mot de passe avec le lien reçu par email (30 min, usage unique)."""
    from datetime import datetime, timezone
    s = db.query(Surveillant).filter_by(reset_token=body.token).first() if body.token else None
    if not s or not s.reset_token_expires_at:
        raise HTTPException(status_code=400, detail="Lien invalide ou expiré")
    if s.reset_token_expires_at.replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
        raise HTTPException(status_code=400, detail="Lien invalide ou expiré")
    mot_de_passe.verifier(body.new_password)
    s.password_hash = hash_password(body.new_password)
    s.mot_de_passe_provisoire = False
    s.reset_token = None
    s.reset_token_expires_at = None
    db.commit()


@router.post("/me/change-password", status_code=204)
def surveillant_changer_mot_de_passe(
    body: SurvChangerMotDePasseIn,
    s: Surveillant = Depends(get_current_surveillant),
    db: Session = Depends(get_db),
):
    """Change le mot de passe du surveillant connecté (mot de passe actuel requis)."""
    if not s.password_hash or not verify_password(body.current_password, s.password_hash):
        raise HTTPException(status_code=401, detail="Mot de passe actuel incorrect")
    mot_de_passe.verifier(body.new_password)
    s.password_hash = hash_password(body.new_password)
    s.mot_de_passe_provisoire = False
    db.commit()


class InformationsSurveillantOut(BaseModel):
    nom: str
    prenom: str
    email: str
    plannings: List[str] = []
    nb_creneaux: int = 0
    premiere_date: Optional[Date] = None
    derniere_date: Optional[Date] = None


@router.get("/me/informations", response_model=InformationsSurveillantOut)
def mes_informations(s: Surveillant = Depends(get_current_surveillant), db: Session = Depends(get_db)):
    """
    Rubrique « Informations personnelles » (menu du profil) : identité, sessions d'oraux
    auxquelles le surveillant est rattaché et récapitulatif de ses créneaux. Lecture seule.
    """
    from sqlalchemy import func as sa_func
    from app.models.planning import Planning
    from app.models.surveillant_planning import SurveillantPlanning

    plannings = [
        nom for (nom,) in db.query(Planning.nom)
        .join(SurveillantPlanning, SurveillantPlanning.planning_id == Planning.id)
        .filter(SurveillantPlanning.surveillant_id == s.id, SurveillantPlanning.actif.is_(True))
        .order_by(Planning.nom)
        .all()
    ]
    nb, premiere, derniere = (
        db.query(sa_func.count(Epreuve.id), sa_func.min(DemiJournee.date), sa_func.max(DemiJournee.date))
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(or_(Epreuve.surveillant_id == s.id, Epreuve.surveillant2_id == s.id))
        .one()
    )
    return InformationsSurveillantOut(
        nom=s.nom, prenom=s.prenom, email=s.email, plannings=plannings,
        nb_creneaux=nb or 0, premiere_date=premiere, derniere_date=derniere,
    )


@router.get("/me", response_model=SurveillantMe)
def me(s: Surveillant = Depends(get_current_surveillant)):
    return SurveillantMe(id=s.id, nom=s.nom, prenom=s.prenom, email=s.email,
                         mot_de_passe_provisoire=bool(s.mot_de_passe_provisoire))


@router.get("/me/epreuves", response_model=List[EpreuveSurveillant])
def mes_epreuves(
    s: Surveillant = Depends(get_current_surveillant),
    db: Session = Depends(get_db),
):
    # Une seule requête (jointures externes) au lieu de 5 requêtes par épreuve : avec
    # une centaine de créneaux, l'ancienne boucle faisait ~500 allers-retours vers la
    # base et la page « Mon planning » mettait très longtemps à se charger.
    # Colonnes seules, pas d'objets complets : charger 9 objets par créneau faisait
    # grimper la mémoire de +150 Mo pour un surveillant affecté à beaucoup de créneaux, et
    # Render coupait le serveur (« Ran out of memory », 512 Mo).
    SallePrep = aliased(Salle)
    Surv1, Surv2 = aliased(Surveillant), aliased(Surveillant)
    rows = (
        db.query(
            Epreuve.id, Epreuve.matiere, Epreuve.heure_debut, Epreuve.heure_fin,
            Epreuve.preparation_minutes, Epreuve.statut, Epreuve.presence_le,
            Epreuve.incident, Epreuve.incident_le, Epreuve.surveillant_id,
            DemiJournee.date.label("date"),
            Candidat.id.label("candidat_id"), Candidat.nom.label("candidat_nom"), Candidat.prenom.label("candidat_prenom"),
            Salle.intitule.label("salle"), SallePrep.intitule.label("salle_prep"),
            Planche.nom.label("planche"),
            Examinateur.nom.label("exam_nom"), Examinateur.prenom.label("exam_prenom"),
            Surv1.id.label("s1_id"), Surv1.nom.label("s1_nom"), Surv1.prenom.label("s1_prenom"),
            Surv2.id.label("s2_id"), Surv2.nom.label("s2_nom"), Surv2.prenom.label("s2_prenom"),
        )
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .outerjoin(Candidat, Epreuve.candidat_id == Candidat.id)
        .outerjoin(Salle, Epreuve.salle_id == Salle.id)
        .outerjoin(SallePrep, Epreuve.salle_preparation_id == SallePrep.id)
        .outerjoin(Planche, Epreuve.planche_id == Planche.id)
        .outerjoin(Examinateur, Epreuve.examinateur_id == Examinateur.id)
        .outerjoin(Surv1, Epreuve.surveillant_id == Surv1.id)
        .outerjoin(Surv2, Epreuve.surveillant2_id == Surv2.id)
        .filter(_de_ce_surveillant(s))
        .order_by(DemiJournee.date, Epreuve.heure_debut)
        .all()
    )

    result = []
    for r in rows:
        second = r.surveillant_id != s.id
        # Binôme : l'autre surveillant du créneau
        b_id, b_nom, b_prenom = (r.s1_id, r.s1_nom, r.s1_prenom) if second else (r.s2_id, r.s2_nom, r.s2_prenom)
        result.append(EpreuveSurveillant(
            id=r.id,
            date=r.date,
            matiere=r.matiere,
            heure_debut=str(r.heure_debut)[:5],
            heure_fin=str(r.heure_fin)[:5],
            preparation_minutes=r.preparation_minutes,
            statut=r.statut,
            candidat_id=r.candidat_id,
            candidat_nom=r.candidat_nom,
            candidat_prenom=r.candidat_prenom,
            salle_intitule=r.salle,
            salle_preparation_intitule=r.salle_prep,
            planche_nom=r.planche,
            examinateur_nom=r.exam_nom,
            examinateur_prenom=r.exam_prenom,
            presence_le=_iso_utc(r.presence_le),
            incident=r.incident,
            incident_le=_iso_utc(r.incident_le),
            est_second_surveillant=second,
            co_surveillant=f"{b_prenom} {b_nom}".strip() if b_id is not None and b_id != s.id else None,
        ))
    return result


@router.get("/contacts")
def contacts_utiles(s: Surveillant = Depends(get_current_surveillant), db: Session = Depends(get_db)):
    """Encadré « Contacts utiles » — éditable côté admin dans Paramétrages > Messages-type
    (code CONTACTS_SURVEILLANT)."""
    mt = db.query(MessageType).filter_by(code="CONTACTS_SURVEILLANT").first()
    # Modèle jamais enregistré par un admin : rien à afficher
    if not mt or not mt.enregistre_le:
        return {"corps_html": ""}
    return {"corps_html": mt.corps_html}


# ── Changements depuis la dernière visite ─────────────────────────────────────

class ChangementOut(BaseModel):
    date: Date
    heure: str
    matiere: str
    type: str  # "ajoute" | "retire" | "modifie"
    details: List[str] = []


class ChangementsOut(BaseModel):
    changements: List[ChangementOut]


def _photo_affectations(s: Surveillant, db: Session) -> dict:
    """Ce qui compte pour le surveillant sur chacun de ses créneaux, par id d'épreuve."""
    SallePrep = aliased(Salle)
    # Colonnes seules (voir mes_epreuves : objets complets = mémoire du serveur dépassée)
    rows = (
        db.query(
            Epreuve.id, Epreuve.heure_debut, Epreuve.matiere, DemiJournee.date.label("date"),
            Salle.intitule.label("salle"), SallePrep.intitule.label("prepa"),
            Candidat.id.label("c_id"), Candidat.nom.label("c_nom"), Candidat.prenom.label("c_prenom"),
        )
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .outerjoin(Candidat, Epreuve.candidat_id == Candidat.id)
        .outerjoin(Salle, Epreuve.salle_id == Salle.id)
        .outerjoin(SallePrep, Epreuve.salle_preparation_id == SallePrep.id)
        .filter(_de_ce_surveillant(s))
        .all()
    )
    return {
        str(r.id): {
            "date": r.date.isoformat(),
            "heure": str(r.heure_debut)[:5],
            "matiere": r.matiere,
            "salle": r.salle,
            "prepa": r.prepa,
            "candidat": f"{r.c_prenom} {r.c_nom}".strip() if r.c_id is not None else None,
        }
        for r in rows
    }


_LIBELLES = [("date", "date"), ("heure", "horaire"), ("salle", "salle"), ("prepa", "salle de préparation"), ("candidat", "candidat")]


def _difference(avant: dict, apres: dict) -> List[ChangementOut]:
    """Créneaux ajoutés, retirés ou modifiés, à partir d'aujourd'hui (heure de Paris)."""
    aujourdhui = datetime.now(PARIS).date().isoformat()
    ajoutes = {k: v for k, v in apres.items() if k not in avant}
    retires = {k: v for k, v in avant.items() if k not in apres}
    paires = [(avant[k], apres[k]) for k in apres if k in avant]
    # Créneau recréé (gabarit réappliqué…) : même date, heure et matière → modification
    for k, v in list(ajoutes.items()):
        jumeau = next((kr for kr, vr in retires.items()
                       if (vr["date"], vr["heure"], vr["matiere"]) == (v["date"], v["heure"], v["matiere"])), None)
        if jumeau:
            paires.append((retires.pop(jumeau), ajoutes.pop(k)))

    out: List[ChangementOut] = []
    for a, b in paires:
        if max(a["date"], b["date"]) < aujourdhui:
            continue
        details = []
        for cle, libelle in _LIBELLES:
            if a.get(cle) != b.get(cle):
                if cle == "date":
                    av, ap = (Date.fromisoformat(x).strftime("%d/%m") for x in (a[cle], b[cle]))
                else:
                    av, ap = a.get(cle) or "—", b.get(cle) or "—"
                details.append(f"{libelle} : {av} → {ap}")
        if details:
            out.append(ChangementOut(date=Date.fromisoformat(b["date"]), heure=b["heure"], matiere=b["matiere"], type="modifie", details=details))
    for v, typ in [(v, "ajoute") for v in ajoutes.values()] + [(v, "retire") for v in retires.values()]:
        if v["date"] >= aujourdhui:
            out.append(ChangementOut(date=Date.fromisoformat(v["date"]), heure=v["heure"], matiere=v["matiere"], type=typ))
    out.sort(key=lambda c: (c.date, c.heure))
    return out


@router.get("/me/changements", response_model=ChangementsOut)
def mes_changements(s: Surveillant = Depends(get_current_surveillant), db: Session = Depends(get_db)):
    """Ce qui a changé dans ses créneaux depuis qu'il a cliqué « J'ai pris connaissance ».
    Première visite : la photo actuelle devient la référence, rien n'est signalé."""
    actuel = _photo_affectations(s, db)
    if not s.affectations_vues:
        s.affectations_vues = json.dumps(actuel)
        db.commit()
        return ChangementsOut(changements=[])
    try:
        avant = json.loads(s.affectations_vues)
    except ValueError:
        avant = actuel
    return ChangementsOut(changements=_difference(avant, actuel))


@router.post("/me/changements/vu", status_code=204)
def changements_vus(s: Surveillant = Depends(get_current_surveillant), db: Session = Depends(get_db)):
    s.affectations_vues = json.dumps(_photo_affectations(s, db))
    db.commit()


@router.post("/me/epreuves/{epreuve_id}/marquer-absent", status_code=204)
def marquer_absent(
    epreuve_id: int,
    s: Surveillant = Depends(get_current_surveillant),
    db: Session = Depends(get_db),
):
    ep = db.get(Epreuve, epreuve_id)
    if not _lui_est_affectee(ep, s):
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    if not ep.candidat_id:
        raise HTTPException(status_code=400, detail="Aucun candidat assigné")
    # Déjà absent (clic répété, ou réponse perdue lors d'une coupure alors que l'absence
    # était enregistrée) : rien à faire, pas d'erreur
    if ep.statut == "ABSENT":
        return
    if ep.statut != "ATTRIBUEE":
        raise HTTPException(status_code=400, detail=f"Statut actuel : {ep.statut}")
    _verifier_epreuve_commencee(ep, db)
    ep.statut = "ABSENT"
    ep.presence_le = None
    db.commit()


@router.delete("/me/epreuves/{epreuve_id}/marquer-absent", status_code=204)
def annuler_absent(
    epreuve_id: int,
    s: Surveillant = Depends(get_current_surveillant),
    db: Session = Depends(get_db),
):
    ep = db.get(Epreuve, epreuve_id)
    if not _lui_est_affectee(ep, s):
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    # Pas (ou plus) absent : déjà annulé, rien à faire
    if ep.statut != "ABSENT":
        return
    ep.statut = "ATTRIBUEE"
    db.commit()


@router.post("/me/epreuves/{epreuve_id}/marquer-present", status_code=204)
def marquer_present(
    epreuve_id: int,
    s: Surveillant = Depends(get_current_surveillant),
    db: Session = Depends(get_db),
):
    """Pointe le candidat arrivé (heure d'arrivée = maintenant). Un candidat marqué absent
    par erreur repasse présent."""
    ep = db.get(Epreuve, epreuve_id)
    if not _lui_est_affectee(ep, s):
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    if not ep.candidat_id:
        raise HTTPException(status_code=400, detail="Aucun candidat assigné")
    _verifier_epreuve_commencee(ep, db)
    if ep.statut == "ABSENT":
        ep.statut = "ATTRIBUEE"
    ep.presence_le = datetime.now(timezone.utc).replace(tzinfo=None)
    db.commit()


@router.delete("/me/epreuves/{epreuve_id}/marquer-present", status_code=204)
def annuler_present(
    epreuve_id: int,
    s: Surveillant = Depends(get_current_surveillant),
    db: Session = Depends(get_db),
):
    """Annule le pointage (candidat pointé par erreur) : il redevient « pas encore pointé »."""
    ep = db.get(Epreuve, epreuve_id)
    if not _lui_est_affectee(ep, s):
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    ep.presence_le = None
    db.commit()


@router.put("/me/epreuves/{epreuve_id}/incident", status_code=204)
def signaler_incident(
    epreuve_id: int,
    body: IncidentIn,
    background_tasks: BackgroundTasks,
    s: Surveillant = Depends(get_current_surveillant),
    db: Session = Depends(get_db),
):
    """Enregistre (ou retire, texte vide) l'incident du créneau. Un incident nouveau ou
    modifié prévient les admins (cloche et email)."""
    ep = db.get(Epreuve, epreuve_id)
    if not _lui_est_affectee(ep, s):
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    texte = body.texte.strip()
    if not texte:
        ep.incident = ep.incident_le = ep.incident_par = None
        db.commit()
        return
    if texte == (ep.incident or ""):
        return
    ep.incident = texte
    ep.incident_le = datetime.now(timezone.utc).replace(tzinfo=None)
    ep.incident_par = f"{s.prenom} {s.nom}".strip()
    dj = db.get(DemiJournee, ep.demi_journee_id)
    candidat = db.get(Candidat, ep.candidat_id) if ep.candidat_id else None
    quand = f"{dj.date.strftime('%d/%m')} {str(ep.heure_debut)[:5]}" if dj else str(ep.heure_debut)[:5]
    qui = f"{candidat.prenom} {candidat.nom}" if candidat else "créneau sans candidat"
    notifier_admins(
        db, background_tasks, "INCIDENT",
        titre=f"Incident signalé — {ep.matiere} {quand}",
        message=f"{ep.incident_par} ({qui}, salle {ep.salle.intitule if ep.salle else '?'}) : {texte}",
        planning_id=dj.planning_id if dj else None,
        candidat_id=ep.candidat_id,
    )
    db.commit()


class ProblemeIn(BaseModel):
    date: Date
    salle: Optional[str] = Field(default=None, max_length=100)  # intitulé ; None = toute la journée
    texte: str = Field(min_length=1, max_length=1000)


@router.post("/me/probleme", status_code=204)
def signaler_probleme(
    body: ProblemeIn,
    background_tasks: BackgroundTasks,
    s: Surveillant = Depends(get_current_surveillant),
    db: Session = Depends(get_db),
):
    """Problème sans lien avec un candidat (salle fermée, matériel, examinateur absent…),
    pour une journée où le surveillant a des créneaux, et éventuellement une de ses salles.
    Rien n'est stocké hors de la notification : les admins sont prévenus (cloche et e-mail),
    le clic ouvre Salles & surveillants sur le planning."""
    texte = body.texte.strip()
    if not texte:
        raise HTTPException(status_code=422, detail="Décrivez le problème.")
    SallePrep = aliased(Salle)
    rows = (
        db.query(Salle.intitule.label("salle"), SallePrep.intitule.label("prepa"), DemiJournee.planning_id)
        .select_from(Epreuve)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .outerjoin(Salle, Epreuve.salle_id == Salle.id)
        .outerjoin(SallePrep, Epreuve.salle_preparation_id == SallePrep.id)
        .filter(
            DemiJournee.date == body.date,
            or_(Epreuve.surveillant_id == s.id, Epreuve.surveillant2_id == s.id),
        )
        .all()
    )
    if not rows:
        raise HTTPException(status_code=404, detail="Vous n'avez aucun créneau ce jour-là.")
    salle = (body.salle or "").strip() or None
    if salle is not None:
        ses_salles = {i for r in rows for i in (r.salle, r.prepa) if i}
        if salle not in ses_salles:
            raise HTTPException(status_code=422, detail="Cette salle ne fait pas partie de vos créneaux ce jour-là.")
    qui = f"{s.prenom} {s.nom}".strip()
    ou = f"salle {salle}" if salle else "journée"
    notifier_admins(
        db, background_tasks, "PROBLEME",
        titre=f"Problème signalé — {body.date.strftime('%d/%m')}{f' · salle {salle}' if salle else ''}",
        message=f"{qui} (surveillant, {ou} du {body.date.strftime('%d/%m/%Y')}) : {texte}",
        planning_id=rows[0].planning_id,
    )
    db.commit()


@router.get("/me/epreuves/export")
def export_planning(
    ids: Optional[str] = None,
    s: Surveillant = Depends(get_current_surveillant),
    db: Session = Depends(get_db),
):
    """Export Excel du planning de surveillance.
    `ids` (« 12,15,18 ») : uniquement ces créneaux — ceux qu'affiche la page avec ses
    filtres (jour, matière, candidat…). Toujours limité aux créneaux du surveillant."""
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment

    epreuves = mes_epreuves(s=s, db=db)
    if ids is not None:
        try:
            gardes = {int(x) for x in ids.split(",") if x.strip()}
        except ValueError:
            raise HTTPException(status_code=422, detail="Paramètre ids invalide")
        epreuves = [ep for ep in epreuves if ep.id in gardes]

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Planning surveillance"

    headers = ["Date", "Matière", "Heure prépa", "Heure passage", "Candidat", "Salle prépa", "Salle", "Examinateur", "Sujet", "Statut", "Présence", "Incident", "Rôle", "Binôme"]
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="C62828")
        cell.alignment = Alignment(horizontal="center")

    JOURS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"]
    MOIS = ["", "jan", "fév", "mar", "avr", "mai", "jun", "jul", "aoû", "sep", "oct", "nov", "déc"]

    for ep in epreuves:
        heure_prep = ""
        if ep.preparation_minutes:
            h, m = map(int, ep.heure_debut.split(":"))
            prep_min = ((h * 60 + m - ep.preparation_minutes) % 1440 + 1440) % 1440
            heure_prep = f"{prep_min // 60:02d}:{prep_min % 60:02d}"

        d = ep.date
        date_str = f"{JOURS[d.weekday()]} {d.day} {MOIS[d.month]} {d.year}"
        candidat_str = f"{ep.candidat_prenom or ''} {ep.candidat_nom or ''}".strip() if ep.candidat_id else "—"
        exam_str = f"{ep.examinateur_prenom or ''} {ep.examinateur_nom or ''}".strip() if ep.examinateur_nom else "—"
        if not ep.candidat_id:
            presence = "—"
        elif ep.statut == "ABSENT":
            presence = "Absent"
        elif ep.presence_le:
            arrivee = datetime.fromisoformat(ep.presence_le).astimezone(PARIS)
            presence = f"Présent ({arrivee:%H:%M})"
        else:
            presence = "Non pointé"
        ws.append([
            date_str, ep.matiere, heure_prep, ep.heure_debut,
            candidat_str, ep.salle_preparation_intitule or "—", ep.salle_intitule or "—",
            exam_str, ep.planche_nom or "—", ep.statut, presence, ep.incident or "",
            "2e surveillant" if ep.est_second_surveillant else "1er surveillant", ep.co_surveillant or "—",
        ])

    for col in ws.columns:
        max_len = max((len(str(c.value or "")) for c in col), default=8)
        ws.column_dimensions[col[0].column_letter].width = min(max_len + 4, 40)

    buf = io.BytesIO()
    wb.save(buf)
    nom = f"{s.nom}_{s.prenom}_surveillance".replace(" ", "_")
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": content_disposition(f"{nom}.xlsx")},
    )
