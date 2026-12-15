"""
Paramétrages admin : messages-type et réinitialisation des mots de passe.
"""
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.admin_guard import require_admin
from app.core.auth import hash_password
from app.core import mot_de_passe
from app.db.deps import get_db
from app.models.candidat import Candidat
from app.models.message_type import MessageType
from app.models.matiere import Matiere
from app.services.publication import oublier_cache_matieres
from app.models.salle import Salle
from app.models.etablissement import Etablissement

router = APIRouter(
    prefix="/admin/parametrages",
    tags=["parametrages"],
    dependencies=[Depends(require_admin)],
)

# ── Codes prédéfinis ────────────────────────────────────────────────────────────

MESSAGE_TYPE_DEFAULTS = {
    "ADMISSIBILITE": {
        "sujet": "Bienvenue sur la plateforme des oraux ECG — vos identifiants de connexion",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Félicitations, vous êtes admissible aux oraux ECG. "
            "Voici vos identifiants pour accéder à la plateforme :</p>"
            "<ul><li><strong>Login :</strong> {login}</li>"
            "<li><strong>Mot de passe provisoire :</strong> {password}</li></ul>"
            "<p>Rendez-vous sur <a href=\"{url}\">{url}</a></p>"
            "<p>Ce mot de passe provisoire est valable <strong>24 heures</strong> : connectez-vous "
            "avant ce délai pour choisir votre mot de passe définitif.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    "CONVOCATION": {
        "sujet": "Confirmation de votre inscription aux oraux ECG",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Votre inscription aux oraux est confirmée pour le <strong>{date}</strong>.</p>"
            "<p>Vos créneaux :</p>{epreuves}"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    "RAPPEL": {
        "sujet": "Rappel — vos oraux ECG ont lieu dans {jours} jour(s)",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Rappel : vos oraux ont lieu le <strong>{date}</strong>.</p>"
            "<p>Vos créneaux :</p>{epreuves}"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    "DESINSCRIPTION": {
        "sujet": "Annulation de votre inscription aux oraux ECG",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Votre inscription aux oraux du <strong>{date}</strong> a bien été annulée.</p>"
            "<p>Vous pouvez vous réinscrire à tout moment sur la plateforme.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    # Envoyé au candidat qui change lui-même de créneau (portail), même quand l'option
    # « Envoyer les convocations aux candidats » est décochée : sans lui, rien ne confirme
    # sa nouvelle place alors que la désinscription, elle, est confirmée par email.
    "CHANGEMENT_CRENEAU": {
        "sujet": "Changement de créneau confirmé — oraux ECG du {date}",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Votre changement de créneau est bien enregistré : vous passez désormais vos oraux "
            "le <strong>{date}</strong> (au lieu du {ancienne_date}).</p>"
            "<p>Vos nouveaux créneaux :</p>{epreuves}"
            "<p>Vos anciens créneaux ont été libérés. Retrouvez votre convocation sur "
            "<a href=\"{url}\">{url}</a>.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    "LISTE_ATTENTE": {
        "sujet": "Enregistrement sur liste d'attente — oraux ECG",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Votre enregistrement sur liste d'attente a bien été pris en compte "
            "pour les journées suivantes :</p>{journees}"
            "<p>Vous serez contacté(e) si une place se libère.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    "PLACE_LIBEREE": {
        "sujet": "Une place s'est libérée pour les oraux ECG",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Une place s'est libérée le <strong>{date}</strong>, une journée pour laquelle "
            "vous êtes inscrit(e) sur liste d'attente.</p>"
            "<p>Cette place n'est pas réservée à votre nom : connectez-vous dès que possible sur "
            "<a href=\"{url}\">{url}</a> pour réserver votre triplet.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    "CHANGEMENT_CANDIDAT": {
        "sujet": "Modification de vos oraux ECG du {date}",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Un changement a été apporté à vos oraux du <strong>{date}</strong> :</p>"
            "{changements}"
            "<p>Vos créneaux à jour :</p>{epreuves}"
            "<p>Merci d'en tenir compte. Retrouvez votre convocation sur <a href=\"{url}\">{url}</a>.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    "CHANGEMENT_EXAMINATEUR": {
        "sujet": "Modification de vos créneaux d'oraux ECG",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Les créneaux suivants ont été modifiés :</p>"
            "{changements}"
            "<p>Votre planning à jour est disponible sur <a href=\"{url}\">{url}</a>.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    "PUBLICATION_NOTES": {
        "sujet": "Vos notes d'oraux ECG sont disponibles",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Vos notes d'oraux sont maintenant disponibles sur la plateforme.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    # Identifiants des surveillants ET des examinateurs (un seul modèle) : {role} vaut
    # « surveillant(e) » ou « examinateur·rice », {url} mène à l'espace correspondant.
    "IDENTIFIANTS_INTERVENANT": {
        "sujet": "Accès à la plateforme des oraux ECG — vos identifiants",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Vous avez été ajouté(e) comme {role} sur la plateforme des oraux ECG.</p>"
            "<p>Vos identifiants de connexion :</p>"
            "<ul><li><strong>Login :</strong> {login}</li>"
            "<li><strong>Mot de passe :</strong> {password}</li></ul>"
            "<p>Accédez à la plateforme : <a href=\"{url}\">{url}</a></p>"
            "<p>Ce mot de passe est provisoire et valable <strong>24 heures</strong> : vous devrez "
            "en choisir un nouveau à la première connexion.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    # Envoyé par /portal/forgot-password — {url} est le lien de réinitialisation (à usage
    # unique), valable {minutes} minutes.
    "REINITIALISATION_MDP": {
        "sujet": "Réinitialisation de votre mot de passe — oraux ECG",
        "corps_html": (
            "<p>Bonjour {prenom} {nom},</p>"
            "<p>Vous avez demandé la réinitialisation du mot de passe de votre compte "
            "(login : <strong>{login}</strong>).</p>"
            "<p>Pour choisir un nouveau mot de passe, cliquez sur ce lien "
            "(valable {minutes} minutes, utilisable une seule fois) :<br>"
            "<a href=\"{url}\">{url}</a></p>"
            "<p>Si vous n'êtes pas à l'origine de cette demande, ignorez cet email : "
            "votre mot de passe actuel reste inchangé.</p>"
            "<p>Cordialement,<br>Le service des admissions</p>"
        ),
    },
    # Pas un email — affiché tel quel dans l'encadré "Consignes importantes" de la page
    # d'accueil du portail candidat (voir /portal/consignes-accueil et
    # frontend/app/candidat/accueil/page.tsx). "sujet" n'est pas utilisé pour ce code.
    "CONSIGNES_ACCUEIL": {
        "sujet": "",
        "corps_html": (
            "<ul>"
            "<li>Les inscriptions sont ouvertes jusqu'à 16h pour le lendemain.</li>"
            "<li>Vous ne pouvez être inscrit qu'à un seul triplet de créneaux à la fois.</li>"
            "<li>Pensez à changer votre mot de passe provisoire dès votre première connexion.</li>"
            "</ul>"
        ),
    },
    # Pas un email — encadré « Contacts utiles » des pages Accueil et Aujourd'hui de
    # l'espace surveillant (voir /surveillant/contacts). Modèle à compléter par l'admin.
    "CONTACTS_SURVEILLANT": {
        "sujet": "",
        "corps_html": (
            "<ul>"
            "<li><strong>Responsable des oraux :</strong> Prénom Nom — 06 00 00 00 00</li>"
            "<li><strong>Salle de coordination :</strong> salle …</li>"
            "<li><strong>En cas d'urgence :</strong> …</li>"
            "</ul>"
        ),
    },
    # Pas un email — page « Contact » de l'espace candidat (menu du profil ; voir
    # /portal/contacts). Modèle à compléter par l'admin : rien ne s'affiche tant qu'il n'a
    # pas été enregistré.
    "CONTACTS_CANDIDAT": {
        "sujet": "",
        "corps_html": (
            "<p><strong>Service des admissions — oraux ECG</strong></p>"
            "<ul>"
            "<li><strong>E-mail :</strong> …</li>"
            "<li><strong>Téléphone :</strong> 01 00 00 00 00 (du lundi au vendredi, 9h–17h)</li>"
            "<li><strong>Adresse :</strong> ENSAE Paris, 5 avenue Henry Le Chatelier, 91120 Palaiseau</li>"
            "</ul>"
        ),
    },
    # Pas un email — page « Contact » de l'espace examinateur (menu du profil ; voir
    # /examinateur/contacts). Même principe que CONTACTS_CANDIDAT.
    "CONTACTS_EXAMINATEUR": {
        "sujet": "",
        "corps_html": (
            "<p><strong>Coordination des oraux ECG</strong></p>"
            "<ul>"
            "<li><strong>Responsable des oraux :</strong> Prénom Nom — 06 00 00 00 00</li>"
            "<li><strong>E-mail :</strong> …</li>"
            "<li><strong>Le jour des oraux :</strong> salle de coordination …</li>"
            "</ul>"
        ),
    },
}


_ANCIENS_IDENTIFIANTS = ("SURVEILLANT_IDENTIFIANTS", "EXAMINATEUR_IDENTIFIANTS")


def _fusionner_identifiants(db: Session) -> None:
    """
    Remplace les anciens modèles SURVEILLANT_IDENTIFIANTS / EXAMINATEUR_IDENTIFIANTS par
    IDENTIFIANTS_INTERVENANT. Le texte déjà personnalisé du modèle surveillant est conservé,
    le rôle écrit en dur y devenant la variable {role}.
    """
    anciens = {m.code: m for m in db.query(MessageType).filter(MessageType.code.in_(_ANCIENS_IDENTIFIANTS)).all()}
    if not anciens:
        return
    if not db.query(MessageType).filter_by(code="IDENTIFIANTS_INTERVENANT").first():
        source = anciens.get("SURVEILLANT_IDENTIFIANTS") or anciens.get("EXAMINATEUR_IDENTIFIANTS")
        if source and source.corps_html:
            corps = source.corps_html
            for role in ("surveillant(e)", "examinateur·rice"):
                corps = corps.replace(role, "{role}")
            db.add(MessageType(code="IDENTIFIANTS_INTERVENANT", sujet=source.sujet, corps_html=corps))
    for m in anciens.values():
        db.delete(m)
    db.flush()


def init_message_types(db: Session) -> None:
    """Crée les message-types manquants avec les valeurs par défaut."""
    _fusionner_identifiants(db)
    for code, defaults in MESSAGE_TYPE_DEFAULTS.items():
        existing = db.query(MessageType).filter_by(code=code).first()
        if not existing:
            db.add(MessageType(code=code, **defaults))
    db.commit()


# ── Schemas ─────────────────────────────────────────────────────────────────────

class MessageTypeOut(BaseModel):
    code: str
    sujet: str
    corps_html: str

    class Config:
        from_attributes = True


class MessageTypeUpdate(BaseModel):
    sujet: str
    corps_html: str


class ResetPasswordOut(BaseModel):
    login: str
    new_password: str


class MatiereCreate(BaseModel):
    intitule: str
    active: bool = True
    planche_requise: bool = True


class MatiereUpdate(BaseModel):
    active: Optional[bool] = None
    planche_requise: Optional[bool] = None
    # Nouveau nom : recopié partout où l'ancien apparaît. Refusé (409) si une autre matière
    # porte déjà ce nom ou un nom équivalent (« Math » → « Maths ») : il faut alors fusionner.
    intitule: Optional[str] = None


class MatiereOut(BaseModel):
    id: int
    intitule: str
    active: bool
    planche_requise: bool = True

    class Config:
        from_attributes = True


class SalleCreate(BaseModel):
    intitule: str
    active: bool = True


class SalleUpdate(BaseModel):
    active: bool


class SalleOut(BaseModel):
    id: int
    intitule: str
    active: bool

    class Config:
        from_attributes = True


# ── Routes message-types ────────────────────────────────────────────────────────

@router.get("/message-types/", response_model=List[MessageTypeOut])
def list_message_types(db: Session = Depends(get_db)):
    """Retourne tous les message-types, en les initialisant si besoin."""
    init_message_types(db)
    return db.query(MessageType).order_by(MessageType.code).all()


@router.get("/message-types/{code}", response_model=MessageTypeOut)
def get_message_type(code: str, db: Session = Depends(get_db)):
    mt = db.query(MessageType).filter_by(code=code.upper()).first()
    if not mt:
        raise HTTPException(status_code=404, detail="Message-type introuvable")
    return mt


@router.put("/message-types/{code}", response_model=MessageTypeOut)
def update_message_type(
    code: str, body: MessageTypeUpdate, db: Session = Depends(get_db)
):
    mt = db.query(MessageType).filter_by(code=code.upper()).first()
    if not mt:
        raise HTTPException(status_code=404, detail="Message-type introuvable")
    mt.sujet = body.sujet
    mt.corps_html = body.corps_html
    mt.enregistre_le = datetime.now(timezone.utc)
    db.commit()
    db.refresh(mt)
    return mt


# ── Réinitialisation mot de passe ───────────────────────────────────────────────

class ResetByEmailIn(BaseModel):
    email: str

@router.post("/candidats/reset-password-by-email", response_model=ResetPasswordOut)
def reset_password_candidat_by_email(body: ResetByEmailIn, db: Session = Depends(get_db)):
    """Génère un nouveau mot de passe temporaire pour un candidat identifié par email."""
    email = body.email.strip().lower()
    if not email:
        raise HTTPException(status_code=400, detail="Email requis")
    c = db.query(Candidat).filter(Candidat.email == email).first()
    if not c:
        raise HTTPException(status_code=404, detail="Aucun candidat trouvé avec cet email")
    new_pwd = mot_de_passe.generer()
    if not c.login:
        c.login = c.email
    c.password_hash = hash_password(new_pwd)
    c.mot_de_passe_provisoire = True
    c.reset_token = None
    c.reset_token_expires_at = None
    db.commit()
    return ResetPasswordOut(login=c.login, new_password=new_pwd)


# Envoi des identifiants d'un candidat (nouveau mot de passe + email ADMISSIBILITE) :
# POST /admin/candidats/{id}/envoyer-identifiants.


# Identifiants examinateur : POST /admin/examinateurs/{id}/envoyer-identifiants
# (même logique que les surveillants : nouveau mot de passe provisoire + email).


# ── Matières ────────────────────────────────────────────────────────────────────

@router.get("/matieres/", response_model=List[MatiereOut])
def list_matieres(db: Session = Depends(get_db)):
    return db.query(Matiere).order_by(Matiere.intitule).all()


def _cle_matiere(intitule: str) -> str:
    """« Maths », « math », « Mathś » → « math » : minuscules, sans accents, sans espaces
    ni « s » final. Deux matières de même clé sont la même matière (cf. « Math » créée à
    côté de « Maths » : épreuves séparées, sans salle ni surveillant par défaut)."""
    import unicodedata
    sans_accents = "".join(
        c for c in unicodedata.normalize("NFD", intitule) if unicodedata.category(c) != "Mn"
    )
    cle = "".join(sans_accents.lower().split())
    return cle[:-1] if len(cle) > 3 and cle.endswith("s") else cle


@router.post("/matieres/", response_model=MatiereOut, status_code=201)
def create_matiere(body: MatiereCreate, db: Session = Depends(get_db)):
    body.intitule = " ".join(body.intitule.split())
    if not body.intitule:
        raise HTTPException(status_code=422, detail="Intitulé requis.")
    cle = _cle_matiere(body.intitule)
    proche = next((x for x in db.query(Matiere).all() if _cle_matiere(x.intitule) == cle), None)
    if proche:
        detail = ("Cette matière existe déjà." if proche.intitule == body.intitule
                  else f"La matière « {proche.intitule} » existe déjà : utilisez-la plutôt que d'en créer une seconde.")
        raise HTTPException(status_code=409, detail=detail)
    m = Matiere(**body.model_dump())
    db.add(m)
    db.commit()
    db.refresh(m)
    return m


@router.patch("/matieres/{matiere_id}", response_model=MatiereOut)
def update_matiere(matiere_id: int, body: MatiereUpdate, db: Session = Depends(get_db)):
    m = db.get(Matiere, matiere_id)
    if not m:
        raise HTTPException(status_code=404, detail="Matière introuvable")
    if body.active is not None:
        m.active = body.active
    if body.planche_requise is not None:
        m.planche_requise = body.planche_requise
        oublier_cache_matieres(db)
    if body.intitule is not None:
        nouveau = " ".join(body.intitule.split())
        if not nouveau:
            raise HTTPException(status_code=422, detail="Intitulé requis.")
        if nouveau != m.intitule:
            cle = _cle_matiere(nouveau)
            autre = next((x for x in db.query(Matiere).all() if x.id != m.id and _cle_matiere(x.intitule) == cle), None)
            if autre:
                raise HTTPException(status_code=409, detail=(
                    f"La matière « {autre.intitule} » existe déjà : fusionnez « {m.intitule} » dans « {autre.intitule} »."
                ))
            _renommer_references(db, m.intitule, nouveau)
            m.intitule = nouveau
            oublier_cache_matieres(db)
    db.commit()
    db.refresh(m)
    return m


def _nom_entree(x) -> str:
    """Une matière de bloc est soit un nom, soit {"nom": …, "duree_minutes": …}."""
    return x.get("nom", "") if isinstance(x, dict) else x


def _cite(liste, intitule: str) -> bool:
    return any(_nom_entree(x) == intitule for x in liste or [])


def _usages_matiere(db: Session, intitule: str) -> dict:
    """Où le nom de la matière est recopié (les épreuves, notes, blocs de journée type,
    fiches examinateurs et salles par défaut gardent le texte, pas l'id)."""
    from app.models.epreuve import Epreuve
    from app.models.note import Note
    from app.models.journee_type_bloc import JourneeTypeBloc
    from app.models.examinateur import Examinateur
    from app.models.planning_salle_defaut import PlanningMatiereSalleDefaut
    return {
        "épreuve(s)": db.query(Epreuve.id).filter(Epreuve.matiere == intitule).count(),
        "note(s)": db.query(Note.id).filter(Note.matiere == intitule).count(),
        "bloc(s) de journée type": sum(1 for b in db.query(JourneeTypeBloc).all() if _cite(b.matieres, intitule)),
        "examinateur(s)": sum(1 for x in db.query(Examinateur).all() if _cite(x.matieres, intitule)),
        "salle(s) par défaut": db.query(PlanningMatiereSalleDefaut.id).filter(PlanningMatiereSalleDefaut.matiere == intitule).count(),
    }


def _decrire_usages(usages: dict) -> str:
    return ", ".join(f"{n} {quoi}" for quoi, n in usages.items() if n)


@router.delete("/matieres/{matiere_id}", status_code=204)
def delete_matiere(matiere_id: int, db: Session = Depends(get_db)):
    m = db.get(Matiere, matiere_id)
    if not m:
        raise HTTPException(status_code=404, detail="Matière introuvable")
    # Supprimer une matière encore utilisée laisserait son nom dans les épreuves et les
    # journées types (qui continueraient d'en générer) sans pouvoir l'y retirer
    usages = _usages_matiere(db, m.intitule)
    if any(usages.values()):
        raise HTTPException(status_code=409, detail=(
            f"« {m.intitule} » est encore utilisée ({_decrire_usages(usages)}). "
            "Renommez-la avec le nom de la matière qui la remplace (les deux seront fusionnées), "
            "ou désactivez-la."
        ))
    db.delete(m)
    db.commit()


class FusionMatiereIn(BaseModel):
    vers_id: int


@router.post("/matieres/{matiere_id}/fusionner")
def fusionner_matiere(matiere_id: int, body: FusionMatiereIn, db: Session = Depends(get_db)):
    """Renomme partout la matière `matiere_id` en `vers_id` (épreuves, notes, blocs de
    journée type, fiches examinateurs, salles par défaut, planches), puis la supprime.
    Pour un doublon comme « Math » / « Maths »."""
    from app.models.planche import Planche

    source, cible = db.get(Matiere, matiere_id), db.get(Matiere, body.vers_id)
    if not source or not cible:
        raise HTTPException(status_code=404, detail="Matière introuvable")
    if source.id == cible.id:
        raise HTTPException(status_code=422, detail="Choisissez une autre matière que celle à fusionner.")
    ancien, nouveau = source.intitule, cible.intitule
    usages = _usages_matiere(db, ancien)
    _renommer_references(db, ancien, nouveau)
    db.query(Planche).filter(Planche.matiere_id == source.id).update({Planche.matiere_id: cible.id}, synchronize_session=False)
    db.delete(source)
    oublier_cache_matieres(db)
    db.commit()
    return {"fusionnee": ancien, "dans": nouveau, "renommes": _decrire_usages(usages) or "aucune référence"}


def _noms_references(db: Session) -> set:
    """Tous les noms de matière recopiés en texte (épreuves, notes, historique des planches,
    blocs de journée type, fiches examinateurs, salles par défaut)."""
    from app.models.epreuve import Epreuve
    from app.models.note import Note
    from app.models.journee_type_bloc import JourneeTypeBloc
    from app.models.examinateur import Examinateur
    from app.models.planning_salle_defaut import PlanningMatiereSalleDefaut
    from app.models.planche_historique import PlancheHistorique
    noms = set()
    for col in (Epreuve.matiere, Note.matiere, PlancheHistorique.matiere, PlanningMatiereSalleDefaut.matiere):
        noms.update(v for (v,) in db.query(col).distinct() if v)
    for b in db.query(JourneeTypeBloc).all():
        noms.update(_nom_entree(x) for x in b.matieres or [])
    for x in db.query(Examinateur).all():
        noms.update(_nom_entree(m) for m in x.matieres or [])
    noms.discard("")
    return noms


@router.get("/matieres/orphelines")
def matieres_orphelines(db: Session = Depends(get_db)):
    """Noms encore utilisés alors que leur matière a été supprimée (ex. « Math » supprimée
    avant que la suppression d'une matière utilisée soit refusée). `suggestion` : la matière
    existante de même clé (« Maths »), s'il y en a une."""
    matieres = db.query(Matiere).all()
    existants = {m.intitule for m in matieres}
    res = []
    for nom in sorted(_noms_references(db) - existants):
        proche = next((m for m in matieres if _cle_matiere(m.intitule) == _cle_matiere(nom)), None)
        res.append({
            "intitule": nom,
            "usages": _decrire_usages(_usages_matiere(db, nom)),
            "suggestion_id": proche.id if proche else None,
        })
    return res


class RattacherOrphelineIn(BaseModel):
    intitule: str
    vers_id: int


@router.post("/matieres/orphelines/rattacher")
def rattacher_orpheline(body: RattacherOrphelineIn, db: Session = Depends(get_db)):
    """Remplace partout un nom orphelin par celui d'une matière existante."""
    cible = db.get(Matiere, body.vers_id)
    if not cible:
        raise HTTPException(status_code=404, detail="Matière introuvable")
    if db.query(Matiere.id).filter(Matiere.intitule == body.intitule).first():
        raise HTTPException(status_code=409, detail=f"« {body.intitule} » est une matière existante : utilisez « Fusionner… ».")
    usages = _usages_matiere(db, body.intitule)
    if not any(usages.values()):
        raise HTTPException(status_code=404, detail=f"« {body.intitule} » n'est plus utilisée nulle part.")
    _renommer_references(db, body.intitule, cible.intitule)
    oublier_cache_matieres(db)
    db.commit()
    return {"ancien": body.intitule, "dans": cible.intitule, "renommes": _decrire_usages(usages)}


def _renommer_references(db: Session, ancien: str, nouveau: str) -> None:
    """Remplace le nom `ancien` par `nouveau` partout où il est recopié en texte (épreuves,
    notes, historique des planches, blocs de journée type, fiches examinateurs, salles par
    défaut). Sert à la fusion et au renommage. Ne commite pas."""
    from app.models.epreuve import Epreuve
    from app.models.note import Note
    from app.models.journee_type_bloc import JourneeTypeBloc
    from app.models.examinateur import Examinateur
    from app.models.planning_salle_defaut import PlanningMatiereSalleDefaut
    from app.models.planche_historique import PlancheHistorique

    def remplacer(liste):
        # « Math » → « Maths » sans doublon si les deux y étaient déjà (la première entrée
        # gagne) ; une entrée {"nom": …} garde ses durées
        res, vus = [], set()
        for x in liste:
            if _nom_entree(x) == ancien:
                x = {**x, "nom": nouveau} if isinstance(x, dict) else nouveau
            if _nom_entree(x) not in vus:
                vus.add(_nom_entree(x))
                res.append(x)
        return res

    db.query(Epreuve).filter(Epreuve.matiere == ancien).update({Epreuve.matiere: nouveau}, synchronize_session=False)
    db.query(Note).filter(Note.matiere == ancien).update({Note.matiere: nouveau}, synchronize_session=False)
    db.query(PlancheHistorique).filter(PlancheHistorique.matiere == ancien).update(
        {PlancheHistorique.matiere: nouveau}, synchronize_session=False)
    for b in db.query(JourneeTypeBloc).all():
        if _cite(b.matieres, ancien):
            b.matieres = remplacer(b.matieres)
    for x in db.query(Examinateur).all():
        if _cite(x.matieres, ancien):
            x.matieres = remplacer(x.matieres)
    # Salles par défaut : celles de la matière cible priment ; sinon reprises telles quelles
    for d in db.query(PlanningMatiereSalleDefaut).filter(PlanningMatiereSalleDefaut.matiere == ancien).all():
        deja = db.query(PlanningMatiereSalleDefaut.id).filter_by(
            planning_id=d.planning_id, matiere=nouveau, jury=d.jury).first()
        if deja:
            db.delete(d)
        else:
            d.matiere = nouveau


# ── Salles ──────────────────────────────────────────────────────────────────────

@router.get("/salles/", response_model=List[SalleOut])
def list_salles(db: Session = Depends(get_db)):
    return db.query(Salle).order_by(Salle.intitule).all()


@router.post("/salles/", response_model=SalleOut, status_code=201)
def create_salle(body: SalleCreate, db: Session = Depends(get_db)):
    existing = db.query(Salle).filter_by(intitule=body.intitule).first()
    if existing:
        raise HTTPException(status_code=409, detail="Cette salle existe déjà.")
    s = Salle(**body.model_dump())
    db.add(s)
    db.commit()
    db.refresh(s)
    return s


@router.patch("/salles/{salle_id}", response_model=SalleOut)
def update_salle(salle_id: int, body: SalleUpdate, db: Session = Depends(get_db)):
    s = db.get(Salle, salle_id)
    if not s:
        raise HTTPException(status_code=404, detail="Salle introuvable")
    s.active = body.active
    db.commit()
    db.refresh(s)
    return s


@router.delete("/salles/{salle_id}", status_code=204)
def delete_salle(salle_id: int, db: Session = Depends(get_db)):
    s = db.get(Salle, salle_id)
    if not s:
        raise HTTPException(status_code=404, detail="Salle introuvable")
    db.delete(s)
    db.commit()


# ── Établissements (code UAI) ────────────────────────────────────────────────────

class EtablissementOut(BaseModel):
    id: int
    code_uai: str
    nom: str
    ville: str | None = None
    departement: str | None = None
    academie: str | None = None

    class Config:
        from_attributes = True


class EtablissementCreate(BaseModel):
    code_uai: str
    nom: str
    ville: str | None = None
    departement: str | None = None
    academie: str | None = None


@router.get("/etablissements/", response_model=List[EtablissementOut])
def list_etablissements(db: Session = Depends(get_db)):
    return db.query(Etablissement).order_by(Etablissement.nom).all()


@router.post("/etablissements/", response_model=EtablissementOut, status_code=201)
def create_etablissement(body: EtablissementCreate, db: Session = Depends(get_db)):
    existing = db.query(Etablissement).filter_by(code_uai=body.code_uai.strip().upper()).first()
    if existing:
        raise HTTPException(status_code=409, detail=f"Le code UAI {body.code_uai} existe déjà.")
    e = Etablissement(
        code_uai=body.code_uai.strip().upper(),
        nom=body.nom.strip(),
        ville=body.ville.strip() if body.ville else None,
        departement=body.departement.strip() if body.departement else None,
        academie=body.academie.strip() if body.academie else None,
    )
    db.add(e)
    db.commit()
    db.refresh(e)
    return e


@router.delete("/etablissements/{etablissement_id}", status_code=204)
def delete_etablissement(etablissement_id: int, db: Session = Depends(get_db)):
    e = db.get(Etablissement, etablissement_id)
    if not e:
        raise HTTPException(status_code=404, detail="Établissement introuvable")
    db.delete(e)
    db.commit()
