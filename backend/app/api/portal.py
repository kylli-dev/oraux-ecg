"""
Portail candidat (routes publiques ou protégées par JWT candidat — pas de clé admin).
"""
from datetime import date as Date, datetime, timezone, time, timedelta
from zoneinfo import ZoneInfo

_PARIS = ZoneInfo("Europe/Paris")


def _now_utc() -> datetime:
    """Retourne l'heure UTC courante en datetime naïf (compatible SQLite)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _ensure_naive(dt: datetime) -> datetime:
    """S'assure qu'un datetime est naïf (supprime tzinfo si présent)."""
    return dt.replace(tzinfo=None) if dt.tzinfo is not None else dt
from typing import List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from app.core import limitation
from app.services.monitoring import signaler_acteur
from pydantic import BaseModel
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.db.deps import get_db
from app.models.candidat import Candidat
from app.models.demi_journee import DemiJournee
from app.models.epreuve import Epreuve
from app.models.planning import Planning
from app.models.inscription import Inscription, InscriptionEpreuve
from app.models.liste_attente import ListeAttente
from app.models.note import Note
from app.models.message_type import MessageType
from app.core.auth import (
    verify_password,
    hash_password,
    create_access_token,
    generate_reset_token,
    reset_token_expiry,
    RESET_TOKEN_EXPIRE_MINUTES,
)
from app.core import mot_de_passe
from app.core.captcha import verifier_captcha
from app.core.portal_guard import require_candidat
from app.services.email import (
    build_from_template, build_reset_password_candidat, date_fr, preparer_changement_creneau, preparer_convocation, preparer_desinscription,
    send_email,
    send_reset_password_candidat,
)
from app.services.inscriptions import annuler_inscriptions_orphelines, epreuves_valides
from app.services.publication import condition_publiable, epreuve_publiable
from app.services.fermeture import planning_clos
from app.services.notifications import notifier_admins

router = APIRouter(prefix="/portal", tags=["portal"])


# ── Schemas ────────────────────────────────────────────────────────────────────

class LoginIn(BaseModel):
    login: str
    password: str
    captcha: Optional[str] = None


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"


class ChangePasswordIn(BaseModel):
    current_password: str
    new_password: str


class ForgotPasswordIn(BaseModel):
    login: str
    captcha: Optional[str] = None


class ResetPasswordIn(BaseModel):
    token: str
    new_password: str


class CandidatMeOut(BaseModel):
    id: int
    nom: str
    prenom: str
    email: str
    profil: Optional[str]
    login: Optional[str]
    mot_de_passe_provisoire: bool = False
    # Planning fermé (services/fermeture.py) : plus d'inscription ni de changement ;
    # seuls le créneau acquis et les notes restent consultables.
    planning_clos: bool = False

    class Config:
        from_attributes = True


class PortalEpreuveOut(BaseModel):
    id: int
    date: Date
    type_dj: str
    heure_debut: str
    heure_fin: str
    matiere: str
    statut: str
    est_le_mien: bool

    class Config:
        from_attributes = True


class PortalPlanningOut(BaseModel):
    planning_id: int
    planning_nom: str
    candidat_id: int
    candidat_nom: str
    candidat_prenom: str
    epreuves: List[PortalEpreuveOut]


class TripletInscrireIn(BaseModel):
    date: Date
    heure_debut: time  # nouveau
    # Identifiant du triplet choisi (TripletOut.cle) : plusieurs triplets peuvent commencer à
    # la même heure. Absent (ancienne page) : triplet retrouvé par son heure de début.
    cle: Optional[str] = None


class NoteOut(BaseModel):
    matiere: str
    valeur: Optional[float]
    published_at: Optional[datetime]

    class Config:
        from_attributes = True


class ListeAttenteIn(BaseModel):
    dates: List[Date]  # Liste des journées cochées (remplace l'existant)


class JourneeDisponibleOut(BaseModel):
    date: Date
    nb_epreuves: int  # Nb d'épreuves prévues ce jour (indicatif)


class ListeAttenteOut(BaseModel):
    dates_cochees: List[Date]
    journees_disponibles: List[JourneeDisponibleOut]


class TripletEpreuveOut(BaseModel):
    id: int
    matiere: str
    heure_debut: str       # heure début examen
    heure_fin: str         # heure fin examen
    heure_prepa: Optional[str] = None  # heure début préparation (si prep > 0)
    demi_journee_type: str  # MATIN / APRES_MIDI
    salle_intitule: Optional[str] = None
    salle_preparation_intitule: Optional[str] = None

    class Config:
        from_attributes = True


class TripletOut(BaseModel):
    date: Date
    heure_debut: time  # nouveau
    heure_fin: time    # nouveau
    nb_epreuves: int
    epreuves: List[TripletEpreuveOut]
    cle: Optional[str] = None      # identifiant du triplet dans la journée (voir services/triplets)
    numero: Optional[int] = None   # numéro de la matrice de la journée type (T5 → 5)


class InscriptionActiveOut(BaseModel):
    id: int
    date: Date
    statut: str
    epreuves: List[TripletEpreuveOut]
    # Faux si le candidat ne peut plus changer de créneau ni se désinscrire (préavis dépassé,
    # ou changements interdits sur ce planning) ; la raison est donnée pour l'affichage
    modifiable: bool = True
    motif_non_modifiable: Optional[str] = None


# ── Auth ───────────────────────────────────────────────────────────────────────

@router.post("/login", response_model=TokenOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    """Authentification candidat par login ou email / mot de passe."""
    identifier = body.login.strip()
    cles = limitation.cles_connexion("candidat", identifier, request)
    limitation.verifier(cles)
    verifier_captcha(body.captcha)
    c = (
        db.query(Candidat).filter_by(login=identifier).first()
        or db.query(Candidat).filter_by(email=identifier).first()
    )
    if not c or not c.password_hash or not verify_password(body.password, c.password_hash):
        limitation.echec(cles, "Identifiants incorrects. Vérifiez votre login et votre mot de passe.")
    limitation.effacer(cles[0][0])
    mot_de_passe.refuser_si_provisoire_expire(c)
    signaler_acteur(request, "candidat", c.id)
    return TokenOut(access_token=create_access_token(c.id))


@router.get("/me", response_model=CandidatMeOut)
def get_me(candidat_id: int = Depends(require_candidat), db: Session = Depends(get_db)):
    """Retourne le profil du candidat connecté."""
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")
    out = CandidatMeOut.model_validate(c)
    out.planning_clos = _clos(db, c)
    return out


def _clos(db: Session, c: Candidat) -> bool:
    planning = db.get(Planning, c.planning_id)
    return bool(planning) and planning_clos(planning)


MESSAGE_CLOS = "Les inscriptions sont closes : le planning des oraux est fermé."


class InformationsPersonnellesOut(BaseModel):
    civilite: Optional[str] = None
    nom: str
    prenom: str
    date_naissance: Optional[str] = None
    email: str
    tel_portable: Optional[str] = None
    cp: Optional[str] = None
    ville: Optional[str] = None
    libelle_pays: Optional[str] = None
    code_candidat: Optional[str] = None
    numero_ine: Optional[str] = None
    classe: Optional[str] = None
    profil: Optional[str] = None
    etablissement: Optional[str] = None
    ville_etablissement: Optional[str] = None
    departement_etablissement: Optional[str] = None
    handicape: Optional[bool] = None
    planning: Optional[str] = None


@router.get("/me/informations", response_model=InformationsPersonnellesOut)
def get_informations_personnelles(candidat_id: int = Depends(require_candidat), db: Session = Depends(get_db)):
    """
    Rubrique « Informations personnelles » du candidat (lecture seule : données issues de
    l'import du concours ; une correction passe par le service des admissions). Le
    commentaire interne de l'admin, le code d'accès et le statut ne sont pas renvoyés.
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")
    planning = db.get(Planning, c.planning_id)
    return InformationsPersonnellesOut(
        civilite=c.civilite, nom=c.nom, prenom=c.prenom, date_naissance=c.date_naissance,
        email=c.email, tel_portable=c.tel_portable, cp=c.cp, ville=c.ville,
        libelle_pays=c.libelle_pays, code_candidat=c.code_candidat, numero_ine=c.numero_ine,
        classe=c.classe, profil=_profil_effectif(c) or None, etablissement=c.etablissement,
        ville_etablissement=c.ville_etablissement, departement_etablissement=c.departement_etablissement,
        handicape=c.handicape, planning=planning.nom if planning else None,
    )


@router.get("/contacts")
def get_contacts(candidat_id: int = Depends(require_candidat), db: Session = Depends(get_db)):
    """
    Page « Contact » de l'espace candidat — éditable côté admin dans Paramétrages >
    Messages-type (code CONTACTS_CANDIDAT). Vide tant qu'un admin ne l'a pas enregistré
    (le modèle par défaut ne contient que des exemples).
    """
    mt = db.query(MessageType).filter_by(code="CONTACTS_CANDIDAT").first()
    if not mt or not mt.enregistre_le:
        return {"corps_html": ""}
    return {"corps_html": mt.corps_html}


@router.get("/consignes-accueil")
def get_consignes_accueil(candidat_id: int = Depends(require_candidat), db: Session = Depends(get_db)):
    """
    Contenu de l'encadré "Consignes importantes" de la page d'accueil candidat —
    éditable côté admin dans Paramétrages > Messages-type (code CONSIGNES_ACCUEIL).
    """
    mt = db.query(MessageType).filter_by(code="CONSIGNES_ACCUEIL").first()
    return {"corps_html": mt.corps_html if mt else ""}


@router.post("/me/change-password", status_code=204)
def change_password(
    body: ChangePasswordIn,
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """Le candidat change son mot de passe (doit fournir l'ancien)."""
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")
    planning = db.get(Planning, c.planning_id)
    if planning and planning.interdire_modification_candidat and not c.mot_de_passe_provisoire:
        raise HTTPException(status_code=403, detail="La modification du profil est interdite pour ce planning.")
    if not c.password_hash or not verify_password(body.current_password, c.password_hash):
        raise HTTPException(status_code=401, detail="Mot de passe actuel incorrect")
    mot_de_passe.verifier(body.new_password)
    c.password_hash = hash_password(body.new_password)
    c.mot_de_passe_provisoire = False
    db.commit()


@router.post("/forgot-password", status_code=204)
def forgot_password(body: ForgotPasswordIn, request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """
    Génère un token de réinitialisation et envoie automatiquement au candidat un email
    contenant le lien pour choisir un nouveau mot de passe (Message-type REINITIALISATION_MDP).

    Accepte le login OU l'adresse email (insensible à la casse) — un candidat qui a oublié
    son mot de passe a souvent aussi oublié son login. Une même adresse email peut
    correspondre à plusieurs comptes (plusieurs plannings) : chacun reçoit son propre lien.

    Retourne toujours 204, que le compte existe ou non (pas d'énumération d'utilisateurs),
    et l'envoi SMTP part en tâche de fond : le temps de réponse ne trahit pas non plus
    l'existence du compte.
    """
    cles = limitation.cles_connexion("candidat-mdp", body.login, request)
    limitation.verifier(cles)
    verifier_captcha(body.captcha)
    limitation.noter(cles)
    saisie = body.login.strip().lower()
    if not saisie:
        return
    candidats = (
        db.query(Candidat)
        .filter(or_(func.lower(Candidat.login) == saisie, func.lower(Candidat.email) == saisie))
        .all()
    )
    for c in candidats:
        if not c.email:
            continue
        c.reset_token = generate_reset_token()
        c.reset_token_expires_at = reset_token_expiry()
        sujet, corps, url = build_reset_password_candidat(
            c.prenom, c.nom, c.login, c.reset_token, RESET_TOKEN_EXPIRE_MINUTES, db=db,
        )
        background_tasks.add_task(send_reset_password_candidat, c.email, c.login, sujet, corps, url)
    db.commit()


@router.post("/reset-password", status_code=204)
def reset_password(body: ResetPasswordIn, db: Session = Depends(get_db)):
    """Réinitialise le mot de passe avec le token reçu par email."""
    c = db.query(Candidat).filter_by(reset_token=body.token).first()
    if not c or not c.reset_token_expires_at:
        raise HTTPException(status_code=400, detail="Token invalide ou expiré")
    if c.reset_token_expires_at.replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
        raise HTTPException(status_code=400, detail="Token invalide ou expiré")
    mot_de_passe.verifier(body.new_password)
    c.password_hash = hash_password(body.new_password)
    c.mot_de_passe_provisoire = False
    c.reset_token = None
    c.reset_token_expires_at = None
    db.commit()


# ── Vue planning (auth JWT) ────────────────────────────────────────────────────
# Les anciennes routes par code d'accès seul (sans mot de passe : /portal/planning,
# /portal/inscription) ont été supprimées — un code de 8 caractères se devine par essais.

@router.get("/me/planning", response_model=PortalPlanningOut)
def get_my_planning(
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """Retourne le planning du candidat connecté (auth JWT)."""
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")
    return _build_planning_out(c, db)


def _build_planning_out(c: Candidat, db: Session) -> PortalPlanningOut:
    planning = db.get(Planning, c.planning_id)
    if not planning:
        raise HTTPException(status_code=404, detail="Planning introuvable")

    djs = (
        db.query(DemiJournee)
        .filter_by(planning_id=c.planning_id)
        .order_by(DemiJournee.date, DemiJournee.heure_debut)
        .all()
    )

    clos = planning_clos(planning)  # planning fermé : seulement les épreuves du candidat
    epreuves_out: List[PortalEpreuveOut] = []
    for dj in djs:
        epreuves = (
            db.query(Epreuve)
            .filter(
                Epreuve.demi_journee_id == dj.id,
                Epreuve.statut.in_(["LIBRE", "ATTRIBUEE"]),
            )
            .order_by(Epreuve.heure_debut)
            .all()
        )
        for e in epreuves:
            est_le_mien = e.candidat_id == c.id
            if e.statut == "ATTRIBUEE" and not est_le_mien:
                continue
            if e.statut == "LIBRE" and (clos or not epreuve_publiable(e)):
                continue
            epreuves_out.append(
                PortalEpreuveOut(
                    id=e.id,
                    date=dj.date,
                    type_dj=dj.type,
                    heure_debut=str(e.heure_debut)[:5],
                    heure_fin=str(e.heure_fin)[:5],
                    matiere=e.matiere,
                    statut=e.statut,
                    est_le_mien=est_le_mien,
                )
            )

    return PortalPlanningOut(
        planning_id=planning.id,
        planning_nom=planning.nom,
        candidat_id=c.id,
        candidat_nom=c.nom,
        candidat_prenom=c.prenom,
        epreuves=epreuves_out,
    )


# ── Triplets & Inscriptions (JWT) ─────────────────────────────────────────────

def _heure_prepa(heure_debut, prep_min: Optional[int]) -> Optional[str]:
    """Retourne l'heure de début de préparation (HH:MM), ou None si pas de prépa."""
    if not prep_min:
        return None
    from datetime import datetime, timedelta
    dt = datetime.combine(datetime(2000, 1, 1), heure_debut) - timedelta(minutes=prep_min)
    return dt.strftime("%H:%M")


# Matieres exclusives par profil : un candidat HGG ne passe pas ESH, et vice-versa
_PROFIL_EXCLUSION: dict = {"HGG": "ESH", "ESH": "HGG"}


def _profil_effectif(c) -> str:
    """Retourne le profil HGG/ESH du candidat, en se rabattant sur la classe si profil est null."""
    if c.profil:
        return c.profil.strip().upper()
    classe = (c.classe or "").upper()
    if "ESH" in classe:
        return "ESH"
    if "HGG" in classe:
        return "HGG"
    return ""


def _cutoff_date(planning: Planning) -> Date:
    """
    Avant heure_previs : J+1 accessible (le candidat peut encore s'inscrire pour demain).
    Après heure_previs : J+2 minimum (trop tard pour demain, au plus tôt après-demain).
    Objectif : éviter les inscriptions de dernière minute la veille au soir.
    Calcul en heure de Paris (Europe/Paris) pour éviter le décalage UTC du serveur Render.
    """
    now_paris = datetime.now(tz=_PARIS)
    today_paris = now_paris.date()
    previs = planning.heure_previs or time(16, 0)
    if now_paris.time() >= previs:
        return today_paris + timedelta(days=2)   # après préavis : J+2 minimum
    return today_paris + timedelta(days=1)        # avant préavis : J+1 minimum


# Composition des triplets : partagée avec la Vue triplets et l'inscription par l'admin
from app.services.triplets import (  # noqa: E402
    MARGIN_TRANSITION_MINUTES,
    rotation_offset as _rotation_offset,
    groupes_pour_profil,
    choisir_epreuves,
)


@router.get("/me/triplets/dates", response_model=List[Date])
def get_dates_triplets(
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """
    Dates (à partir du préavis) ayant au moins une épreuve LIBRE et publiable pour le profil
    du candidat. Requête légère : la page « Mes créneaux » s'en sert pour son filtre, puis
    charge les triplets d'UNE date à la fois (calculer toutes les journées d'un coup était
    trop long et faisait planter la page).
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")
    planning = db.get(Planning, c.planning_id)
    if planning_clos(planning):
        return []  # planning fermé : aucun créneau proposé
    q = (
        db.query(DemiJournee.date)
        .join(Epreuve, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            DemiJournee.planning_id == c.planning_id,
            DemiJournee.date >= _cutoff_date(planning),
            Epreuve.statut == "LIBRE",
            condition_publiable(planning.exigence_publication),
        )
    )
    profil = _profil_effectif(c)
    matiere_exclue = _PROFIL_EXCLUSION.get(profil)
    if matiere_exclue:
        q = q.filter(func.upper(Epreuve.matiere) != matiere_exclue)
    dates = [d for (d,) in q.distinct().order_by(DemiJournee.date).all()]
    if not matiere_exclue or not dates:
        return dates
    # Même règle que get_triplets : une journée qui a la matière de l'autre profil sans
    # avoir celle du candidat (ex. journée ESH pour un HGG) ne lui propose aucun triplet,
    # même s'il y reste des épreuves communes libres. Sans ce filtre, la page choisissait
    # par défaut une date où le candidat ne peut pas s'inscrire.
    matieres_par_date: dict = {}
    for d, m in (
        db.query(DemiJournee.date, func.upper(Epreuve.matiere))
        .join(Epreuve, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(DemiJournee.planning_id == c.planning_id, DemiJournee.date.in_(dates))
        .distinct()
        .all()
    ):
        matieres_par_date.setdefault(d, set()).add(m)
    return [
        d for d in dates
        if not (matiere_exclue in matieres_par_date.get(d, set()) and profil not in matieres_par_date.get(d, set()))
    ]


@router.get("/me/triplets", response_model=List[TripletOut])
def get_triplets(
    date: Optional[Date] = Query(default=None),
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """
    Retourne les triplets disponibles à l'inscription : ceux de la matrice de la journée
    type quand la journée en vient, sinon la rotation (voir services/triplets). Un triplet
    est disponible si chacune de ses cases a une épreuve LIBRE.
    `date` : limite le calcul à cette journée (usage normal de la page candidat).
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")

    planning = db.get(Planning, c.planning_id)
    if planning_clos(planning):
        return []  # planning fermé : aucun créneau proposé
    cutoff = _cutoff_date(planning)

    q_djs = db.query(DemiJournee).filter(
        DemiJournee.planning_id == c.planning_id,
        DemiJournee.date >= cutoff,
    )
    if date is not None:
        q_djs = q_djs.filter(DemiJournee.date == date)
    djs = q_djs.order_by(DemiJournee.date, DemiJournee.heure_debut).all()

    from collections import defaultdict

    djs_by_date: dict = defaultdict(list)
    for dj in djs:
        djs_by_date[dj.date].append(dj)

    result = []
    for date in sorted(djs_by_date.keys()):
        djs_of_day = djs_by_date[date]

        # Fusionner toutes les demi-journées du jour (même algorithme que la vue admin).
        # Traiter MATIN + APRES_MIDI ensemble permet d'avoir assez de créneaux pour
        # former des rounds N² complets même si chaque demi-journée seule est trop courte.
        all_day_epreuves_raw: list = []
        epreuve_to_dj: dict = {}
        for dj in djs_of_day:
            dj_epreuves = (
                db.query(Epreuve)
                .filter(Epreuve.demi_journee_id == dj.id)
                .order_by(Epreuve.heure_debut, Epreuve.matiere)
                .all()
            )
            for e in dj_epreuves:
                all_day_epreuves_raw.append(e)
                epreuve_to_dj[e.id] = dj

        if not all_day_epreuves_raw:
            continue

        # Filtrage par profil candidat (HGG / ESH)
        profil_upper = _profil_effectif(c)
        matiere_exclue = _PROFIL_EXCLUSION.get(profil_upper)
        if matiere_exclue:
            had_exclusion = any(e.matiere.upper() == matiere_exclue for e in all_day_epreuves_raw)
            if had_exclusion and not any(e.matiere.upper() == profil_upper for e in all_day_epreuves_raw):
                continue

        seen: set = set()
        for groupe in groupes_pour_profil(all_day_epreuves_raw, profil_upper, matiere_exclue):
            # Seules les épreuves avec salle, examinateur, surveillant et planche sont proposées
            choisies = choisir_epreuves(groupe, ("LIBRE",), epreuve_publiable)
            if not choisies:
                continue
            candidate = [(e, epreuve_to_dj[e.id]) for e in choisies]

            # Déduplication par combinaison d'épreuves
            key = frozenset(e.id for e, _ in candidate)
            if key in seen:
                continue
            seen.add(key)

            heure_debut_first = min(e.heure_debut for e, _ in candidate)
            heure_fin_last = max(e.heure_fin for e, _ in candidate)
            epreuves_out = sorted(
                [
                    TripletEpreuveOut(
                        id=e.id,
                        matiere=e.matiere,
                        heure_debut=str(e.heure_debut)[:5],
                        heure_fin=str(e.heure_fin)[:5],
                        heure_prepa=_heure_prepa(e.heure_debut, e.preparation_minutes),
                        demi_journee_type=dj_ref.type,
                        salle_intitule=e.salle.intitule if e.salle else None,
                        salle_preparation_intitule=e.salle_preparation.intitule if e.salle_preparation else None,
                    )
                    for e, dj_ref in candidate
                ],
                key=lambda x: x.heure_prepa or x.heure_debut,
            )
            result.append(
                TripletOut(
                    date=date,
                    heure_debut=heure_debut_first,
                    heure_fin=heure_fin_last,
                    nb_epreuves=len(candidate),
                    epreuves=epreuves_out,
                    cle=groupe.cle,
                    numero=groupe.numero,
                )
            )

    return result


@router.get("/me/inscription", response_model=Optional[InscriptionActiveOut])
def get_inscription(
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """Retourne l'inscription active du candidat, ou null."""
    insc = (
        db.query(Inscription)
        .filter_by(candidat_id=candidat_id, statut="ACTIVE")
        .first()
    )
    if not insc:
        return None
    eps = epreuves_valides(insc)
    if not eps:
        # Inscription vidée par la suppression de ses épreuves : annulée, pas affichée
        annuler_inscriptions_orphelines(db)
        db.commit()
        return None

    epreuves_out = []
    for e in eps:
        dj = db.get(DemiJournee, e.demi_journee_id)
        epreuves_out.append(
            TripletEpreuveOut(
                id=e.id,
                matiere=e.matiere,
                heure_debut=str(e.heure_debut)[:5],
                heure_fin=str(e.heure_fin)[:5],
                heure_prepa=_heure_prepa(e.heure_debut, e.preparation_minutes),
                demi_journee_type=dj.type,
                salle_intitule=e.salle.intitule if e.salle else None,
                salle_preparation_intitule=e.salle_preparation.intitule if e.salle_preparation else None,
            )
        )
    epreuves_out.sort(key=lambda x: x.heure_prepa or x.heure_debut)

    # Récupérer la date depuis la première épreuve
    first_dj = db.get(DemiJournee, eps[0].demi_journee_id)
    # Mêmes règles que la désinscription (annuler_inscription) : la page n'affiche pas
    # d'action que le serveur refuserait
    planning = db.get(Planning, db.get(Candidat, candidat_id).planning_id)
    motif = None
    if planning is not None and planning.interdire_changement_creneau:
        motif = "Les changements de créneau ne sont pas autorisés pour ces oraux."
    elif planning is not None and first_dj.date < _cutoff_date(planning):
        motif = "Vos oraux sont trop proches : il n'est plus possible de changer de créneau ni de vous désinscrire."
    return InscriptionActiveOut(
        id=insc.id,
        date=first_dj.date,
        statut=insc.statut,
        epreuves=epreuves_out,
        modifiable=motif is None,
        motif_non_modifiable=motif,
    )


@router.post("/me/inscriptions", response_model=InscriptionActiveOut, status_code=201)
def s_inscrire_triplet(
    body: TripletInscrireIn,
    background_tasks: BackgroundTasks,
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """
    Inscrit le candidat au triplet du jour choisi.
    Si déjà inscrit : swap atomique (annule l'ancienne, crée la nouvelle).
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")

    planning = db.get(Planning, c.planning_id)

    # Vérifier que le planning est ouvert aux inscriptions
    if planning_clos(planning):
        raise HTTPException(status_code=403, detail=MESSAGE_CLOS)
    if planning.statut != "OUVERT":
        raise HTTPException(
            status_code=403,
            detail="Les inscriptions ne sont pas ouvertes pour ce planning.",
        )
    now = _now_utc()
    if now < _ensure_naive(planning.date_ouverture_inscriptions):
        raise HTTPException(
            status_code=403,
            detail="Les inscriptions n'ont pas encore débuté.",
        )
    if now > _ensure_naive(planning.date_fermeture_inscriptions):
        raise HTTPException(
            status_code=403,
            detail="La période d'inscription est terminée.",
        )

    cutoff = _cutoff_date(planning)
    if body.date < cutoff:
        raise HTTPException(
            status_code=400,
            detail=f"Les inscriptions pour cette date sont closes (préavis : {planning.heure_previs}).",
        )

    # Changer de créneau, c'est aussi quitter l'ancien : même préavis que pour se désinscrire,
    # sinon un candidat attendu demain (ou déjà passé) libérait sa place à la dernière minute
    actuelle = db.query(Inscription).filter_by(candidat_id=candidat_id, statut="ACTIVE").first()
    if actuelle:
        dates_actuelles = [db.get(DemiJournee, e.demi_journee_id).date for e in epreuves_valides(actuelle)]
        if dates_actuelles and min(dates_actuelles) < cutoff:
            raise HTTPException(
                status_code=400,
                detail=f"Vous êtes inscrit le {min(dates_actuelles).strftime('%d/%m/%Y')} : la date de préavis est "
                       "dépassée, vous ne pouvez plus changer de créneau. Contactez le service des admissions.",
            )

    # Vérifier l'interdiction de changement de créneau (si déjà inscrit)
    if planning.interdire_changement_creneau:
        inscription_active = (
            db.query(Inscription)
            .filter_by(candidat_id=candidat_id, statut="ACTIVE")
            .first()
        )
        if inscription_active:
            raise HTTPException(
                status_code=403,
                detail="Le changement de créneau est interdit pour ce planning.",
            )

    # Récupérer toutes les demi-journées du jour pour reconstituer la grille de rotation
    djs = (
        db.query(DemiJournee)
        .filter_by(planning_id=c.planning_id)
        .filter(DemiJournee.date == body.date)
        .order_by(DemiJournee.heure_debut)
        .all()
    )
    if not djs:
        raise HTTPException(status_code=404, detail="Aucune épreuve trouvée pour cette date.")

    # Même algorithme combiné que get_triplets : toutes les demi-journées du jour ensemble
    all_day_epreuves_raw: list = []
    epreuve_to_dj: dict = {}
    for dj in djs:
        dj_epreuves = (
            db.query(Epreuve)
            .filter(Epreuve.demi_journee_id == dj.id)
            .order_by(Epreuve.heure_debut, Epreuve.matiere)
            .all()
        )
        for e in dj_epreuves:
            all_day_epreuves_raw.append(e)
            epreuve_to_dj[e.id] = dj

    # Même composition des triplets que get_triplets (profil HGG / ESH compris)
    profil_upper = _profil_effectif(c)
    matiere_exclue = _PROFIL_EXCLUSION.get(profil_upper)

    epreuves_a_attribuer = None
    for groupe in groupes_pour_profil(all_day_epreuves_raw, profil_upper, matiere_exclue):
        choisies = choisir_epreuves(groupe, ("LIBRE",), epreuve_publiable)
        if not choisies:
            continue
        if body.cle is not None:
            trouve = groupe.cle == body.cle
        else:
            trouve = min(e.heure_debut for e in choisies) == body.heure_debut
        if trouve:
            epreuves_a_attribuer = choisies
            break

    if epreuves_a_attribuer is None:
        raise HTTPException(status_code=400, detail="Créneau de départ invalide ou indisponible.")

    # Annuler l'inscription existante (swap atomique)
    ancienne = (
        db.query(Inscription)
        .filter_by(candidat_id=candidat_id, statut="ACTIVE")
        .first()
    )
    ancienne_date = None
    if ancienne:
        anciennes_dates = [
            dj.date for dj in (db.get(DemiJournee, e.demi_journee_id) for e in epreuves_valides(ancienne))
            if dj is not None
        ]
        ancienne_date = min(anciennes_dates) if anciennes_dates else None
        for e in epreuves_valides(ancienne):
            e.candidat_id = None
            e.statut = "LIBRE"
        ancienne.statut = "ANNULEE"
        ancienne.cancelled_at = _now_utc()

    # Créer la nouvelle inscription
    nouvelle = Inscription(candidat_id=candidat_id, statut="ACTIVE")
    db.add(nouvelle)
    db.flush()

    epreuves_out = []
    for e in epreuves_a_attribuer:
        e.candidat_id = candidat_id
        e.statut = "ATTRIBUEE"
        db.add(InscriptionEpreuve(inscription_id=nouvelle.id, epreuve_id=e.id))
        dj = epreuve_to_dj[e.id]
        epreuves_out.append(
            TripletEpreuveOut(
                id=e.id,
                matiere=e.matiere,
                heure_debut=str(e.heure_debut)[:5],
                heure_fin=str(e.heure_fin)[:5],
                heure_prepa=_heure_prepa(e.heure_debut, e.preparation_minutes),
                demi_journee_type=dj.type,
            )
        )

    c.statut = "INSCRIT"
    # Un candidat inscrit (ou qui vient de changer de créneau) sort de la liste d'attente —
    # comme lors d'une inscription faite par l'admin (gestion_candidats.admin_inscrire). Sans
    # ça, il restait affiché « en liste d'attente » côté admin alors qu'il était déjà inscrit,
    # et la liste d'attente ne peut de toute façon plus être modifiée tant qu'il l'est.
    db.query(ListeAttente).filter_by(candidat_id=candidat_id).delete()
    # Changement de créneau : confirmation toujours envoyée (Message-type CHANGEMENT_CRENEAU),
    # le candidat doit savoir que sa nouvelle place est prise. Première inscription :
    # convocation (Message-type CONVOCATION) si le planning l'autorise (option « Envoyer les
    # convocations aux candidats »).
    if ancienne:
        email_convocation = preparer_changement_creneau(db, c, epreuves_a_attribuer, ancienne_date)
    elif planning.envoyer_convocations:
        email_convocation = preparer_convocation(db, c, epreuves_a_attribuer)
    else:
        email_convocation = None
    db.commit()
    if email_convocation:
        background_tasks.add_task(send_email, *email_convocation)

    return InscriptionActiveOut(
        id=nouvelle.id,
        date=body.date,
        statut="ACTIVE",
        epreuves=sorted(epreuves_out, key=lambda x: x.heure_debut),
    )


@router.delete("/me/inscriptions/{inscription_id}", status_code=204)
def annuler_inscription(
    inscription_id: int,
    background_tasks: BackgroundTasks,
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """Annule l'inscription active du candidat."""
    insc = db.get(Inscription, inscription_id)
    if not insc or insc.candidat_id != candidat_id or insc.statut != "ACTIVE":
        raise HTTPException(status_code=404, detail="Inscription introuvable")

    planning = db.get(Planning, db.get(Candidat, candidat_id).planning_id)
    if planning_clos(planning):
        raise HTTPException(status_code=403, detail=MESSAGE_CLOS)
    if planning.statut != "OUVERT":
        raise HTTPException(status_code=403, detail="Les inscriptions ne sont pas ouvertes.")
    if planning.interdire_changement_creneau:
        raise HTTPException(status_code=403, detail="La désinscription est interdite pour ce planning.")
    now = _now_utc()
    if now > _ensure_naive(planning.date_fermeture_inscriptions):
        raise HTTPException(status_code=403, detail="La période d'inscription est terminée.")
    # Vérifier le préavis sur la date du triplet
    eps = epreuves_valides(insc)
    first_dj = db.get(DemiJournee, eps[0].demi_journee_id) if eps else None
    cutoff = _cutoff_date(planning)
    if first_dj is not None and first_dj.date < cutoff:
        raise HTTPException(
            status_code=400,
            detail="La date de préavis est dépassée, vous ne pouvez plus vous désinscrire.",
        )

    c = db.get(Candidat, candidat_id)
    # Confirmation par email (Message-type DESINSCRIPTION), préparée avant de libérer les épreuves
    email_desinscription = preparer_desinscription(db, c, eps)
    for e in eps:
        e.candidat_id = None
        e.statut = "LIBRE"
    insc.statut = "ANNULEE"
    insc.cancelled_at = _now_utc()
    c.statut = "IMPORTE"
    db.commit()
    if email_desinscription:
        background_tasks.add_task(send_email, *email_desinscription)


# ── Notes (JWT) ───────────────────────────────────────────────────────────────

@router.get("/me/notes", response_model=List[NoteOut])
def get_notes(
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """
    Retourne uniquement les notes publiées du candidat — la note FINALE de chaque épreuve :
    la note harmonisée si elle existe (l'admin a pu la corriger à l'harmonisation), sinon la
    note saisie par l'examinateur.
    """
    notes = (
        db.query(Note)
        .filter_by(candidat_id=candidat_id, statut="PUBLIE")
        .order_by(Note.matiere)
        .all()
    )
    return [
        NoteOut(
            matiere=n.matiere,
            valeur=n.note_harmonisee if n.note_harmonisee is not None else n.valeur,
            published_at=n.published_at,
        )
        for n in notes
    ]


# ── Liste d'attente (JWT) ─────────────────────────────────────────────────────

@router.get("/me/liste-attente", response_model=ListeAttenteOut)
def get_liste_attente(
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """
    Retourne :
    - les journées cochées par le candidat
    - les journées disponibles à partir de J+1 ayant des épreuves
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")

    planning = db.get(Planning, c.planning_id)
    cutoff = _cutoff_date(planning)
    if planning_clos(planning):
        # Planning fermé : plus aucune journée proposée
        cochees = [la.date for la in db.query(ListeAttente).filter_by(candidat_id=candidat_id).all()]
        return ListeAttenteOut(dates_cochees=cochees, journees_disponibles=[])

    # Profil effectif : champ profil en priorité, sinon dérivé de classe
    def _profil_effectif(cand) -> str:
        if cand.profil:
            return cand.profil.strip().upper()
        classe = (cand.classe or "").upper()
        if "ESH" in classe:
            return "ESH"
        if "HGG" in classe:
            return "HGG"
        return ""

    profil_effectif = _profil_effectif(c)

    # Journées disponibles = dates avec au moins 1 épreuve LIBRE à partir du cutoff
    # Si le candidat a un profil effectif, on filtre par matière
    from collections import defaultdict
    dj_ids_map = {
        dj.id: dj.date
        for dj in db.query(DemiJournee).filter(
            DemiJournee.planning_id == c.planning_id,
            DemiJournee.date >= cutoff,
        ).all()
    }

    if dj_ids_map:
        q = db.query(Epreuve).filter(
            Epreuve.demi_journee_id.in_(dj_ids_map.keys()),
            Epreuve.statut == "LIBRE",
            condition_publiable(planning.exigence_publication),
        )
        if profil_effectif:
            q = q.filter(Epreuve.matiere == profil_effectif)

        by_date: dict = defaultdict(int)
        for ep in q.all():
            date = dj_ids_map[ep.demi_journee_id]
            by_date[date] += 1
    else:
        by_date = {}

    journees = [
        JourneeDisponibleOut(date=d, nb_epreuves=n)
        for d, n in sorted(by_date.items())
        if n > 0
    ]

    # Dates déjà cochées
    cochees = [
        la.date
        for la in db.query(ListeAttente).filter_by(candidat_id=candidat_id).all()
    ]

    return ListeAttenteOut(dates_cochees=cochees, journees_disponibles=journees)


@router.put("/me/liste-attente", status_code=204)
def update_liste_attente(
    body: ListeAttenteIn,
    background_tasks: BackgroundTasks,
    candidat_id: int = Depends(require_candidat),
    db: Session = Depends(get_db),
):
    """
    Remplace les disponibilités du candidat.
    Interdit si le candidat est déjà inscrit à un triplet.
    """
    # Vérifier qu'il n'est pas déjà inscrit
    inscrit = (
        db.query(Inscription)
        .filter_by(candidat_id=candidat_id, statut="ACTIVE")
        .first()
    )
    if inscrit:
        raise HTTPException(
            status_code=409,
            detail="Vous êtes déjà inscrit aux oraux. Désinscrivez-vous d'abord.",
        )

    c = db.get(Candidat, candidat_id)
    planning = db.get(Planning, c.planning_id)
    if planning_clos(planning):
        raise HTTPException(status_code=403, detail=MESSAGE_CLOS)
    cutoff = _cutoff_date(planning)
    profil_effectif = _profil_effectif(c)

    # Valider que toutes les dates sont >= cutoff et concernent le profil du candidat
    for d in body.dates:
        if d < cutoff:
            raise HTTPException(
                status_code=400,
                detail=f"La date {d} n'est pas disponible (préavis dépassé).",
            )
        if profil_effectif:
            djs_d = db.query(DemiJournee).filter_by(planning_id=c.planning_id).filter(DemiJournee.date == d).all()
            dj_ids_d = [dj.id for dj in djs_d]
            has_epreuve = dj_ids_d and db.query(Epreuve).filter(
                Epreuve.demi_journee_id.in_(dj_ids_d),
                Epreuve.statut == "LIBRE",
                condition_publiable(planning.exigence_publication),
                Epreuve.matiere == profil_effectif,
            ).first()
            if not has_epreuve:
                raise HTTPException(
                    status_code=400,
                    detail=f"La date {d} ne correspond pas à votre profil ({profil_effectif}).",
                )

    # Supprimer les anciennes entrées et recréer
    anciennes = {la.date for la in db.query(ListeAttente).filter_by(candidat_id=candidat_id).all()}
    db.query(ListeAttente).filter_by(candidat_id=candidat_id).delete()
    dates = sorted(set(body.dates))
    for d in dates:
        db.add(ListeAttente(candidat_id=candidat_id, date=d))
    # Admins prévenus (cloche + email) quand le candidat coche de nouvelles journées ou en
    # retire — une seule notification par enregistrement, qui résume les deux
    nouvelles = sorted(set(dates) - anciennes)
    retirees = sorted(anciennes - set(dates))
    if nouvelles or retirees:
        phrases = []
        if nouvelles:
            phrases.append(
                f"Nouvelle demande de liste d'attente de {c.prenom} {c.nom} ({planning.nom}) pour : "
                f"{', '.join(date_fr(d) for d in nouvelles)}."
            )
        if retirees:
            if not dates:
                phrases.append(
                    f"{c.prenom} {c.nom} ({planning.nom}) s'est retiré(e) de la liste d'attente "
                    f"(journées retirées : {', '.join(date_fr(d) for d in retirees)})."
                )
            else:
                phrases.append(
                    f"{c.prenom} {c.nom} ({planning.nom}) a retiré de sa liste d'attente : "
                    f"{', '.join(date_fr(d) for d in retirees)}."
                )
        titre = (
            f"Liste d'attente : {c.prenom} {c.nom}" if nouvelles
            else f"Liste d'attente : retrait de {c.prenom} {c.nom}"
        )
        notifier_admins(
            db, background_tasks, "LISTE_ATTENTE",
            titre=titre,
            message=" ".join(phrases),
            planning_id=c.planning_id,
            candidat_id=c.id,
        )
    db.commit()

    # Confirmation par email (Message-type LISTE_ATTENTE) — seulement si de nouvelles
    # journées ont été cochées : décocher une date ou ré-enregistrer à l'identique ne
    # renvoie pas d'email. Le corps récapitule toutes les journées actuellement cochées.
    if c.email and set(dates) - anciennes:
        journees = "<ul>" + "".join(f"<li>{date_fr(d)}</li>" for d in dates) + "</ul>"
        message = build_from_template(db, "LISTE_ATTENTE", {"prenom": c.prenom, "nom": c.nom, "journees": journees})
        if message:
            background_tasks.add_task(send_email, c.email, *message)


