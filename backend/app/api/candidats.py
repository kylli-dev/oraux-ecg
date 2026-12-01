from typing import List, Optional


from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.mot_de_passe import generer as generer_mot_de_passe
from app.core.admin_guard import require_admin
from app.db.deps import get_db
from app.models.candidat import Candidat
from app.models.epreuve import Epreuve
from app.models.inscription import Inscription, InscriptionEpreuve
from app.models.liste_attente import ListeAttente
from app.models.note import Note
from app.models.planning import Planning
from app.schemas.candidat import (
    CandidatCreate,
    CandidatCreateOut,
    CandidatDetailOut,
    CandidatOut,
    CandidatUpdate,
)

router = APIRouter(
    prefix="/admin/candidats",
    tags=["candidats"],
    dependencies=[Depends(require_admin)],
)


# ── CRUD candidats ─────────────────────────────────────────────────────────────

@router.get("/", response_model=List[CandidatOut])
def list_candidats(planning_id: Optional[int] = None, db: Session = Depends(get_db)):
    q = db.query(Candidat)
    if planning_id:
        q = q.filter_by(planning_id=planning_id)
    candidats = q.order_by(Candidat.nom, Candidat.prenom).all()

    # Candidats ayant un créneau : inscription active liée à au moins une épreuve existante
    # (une seule requête, plutôt qu'une par candidat)
    avec_creneau_q = (
        db.query(Inscription.candidat_id)
        .join(InscriptionEpreuve, InscriptionEpreuve.inscription_id == Inscription.id)
        .join(Epreuve, Epreuve.id == InscriptionEpreuve.epreuve_id)
        .filter(Inscription.statut == "ACTIVE")
    )
    if planning_id:
        avec_creneau_q = avec_creneau_q.join(Candidat, Candidat.id == Inscription.candidat_id).filter(
            Candidat.planning_id == planning_id
        )
    avec_creneau = {cid for (cid,) in avec_creneau_q.distinct().all()}

    sortie = []
    for c in candidats:
        o = CandidatOut.model_validate(c)
        o.a_un_creneau = c.id in avec_creneau
        sortie.append(o)
    return sortie


def _infos_etablissement(code_uai: str, db: Session) -> dict:
    """Nom, ville et département de l'établissement, recopiés depuis le référentiel."""
    from app.models.etablissement import Etablissement
    etab = db.query(Etablissement).filter_by(code_uai=code_uai).first()
    if not etab:
        raise HTTPException(status_code=422, detail=f"Établissement {code_uai} introuvable dans le référentiel")
    return dict(etablissement=etab.nom, ville_etablissement=etab.ville, departement_etablissement=etab.departement)


@router.post("/", response_model=CandidatCreateOut, status_code=201)
def create_candidat(body: CandidatCreate, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """
    Ajout manuel d'un candidat. Comme l'import Excel : login = email et mot de passe
    provisoire (renvoyé une seule fois), pour que le candidat puisse se connecter au portail.
    L'établissement est recopié depuis le référentiel (code UAI). Les identifiants ne sont
    envoyés par email (Message-type ADMISSIBILITE) que si l'admin le demande.
    """
    from app.core.auth import hash_password
    from app.services.email import build_admissibilite, email_configure, send_email

    if not db.get(Planning, body.planning_id):
        raise HTTPException(status_code=404, detail="Planning introuvable")
    if db.query(Candidat).filter(Candidat.planning_id == body.planning_id, func.lower(Candidat.email) == body.email).first():
        raise HTTPException(status_code=409, detail=f"Un candidat avec l'adresse {body.email} existe déjà dans ce planning")
    if db.query(Candidat).filter(func.lower(Candidat.login) == body.email).first():
        raise HTTPException(
            status_code=409,
            detail=f"L'identifiant {body.email} est déjà utilisé par un candidat d'un autre planning",
        )
    if body.envoyer_identifiants and not email_configure():
        raise HTTPException(
            status_code=503,
            detail="L'envoi d'emails n'est pas configuré sur le serveur : décochez « Envoyer les identifiants par e-mail »",
        )
    data = body.model_dump(exclude={"envoyer_identifiants"})
    if body.code_uai:
        data.update(_infos_etablissement(body.code_uai, db))
    if not data.get("classe"):
        data["classe"] = f"ECG - Maths approfondies et {body.profil}"

    mot_de_passe = generer_mot_de_passe()
    c = Candidat(**data, login=body.email, password_hash=hash_password(mot_de_passe), mot_de_passe_provisoire=True)
    db.add(c)
    db.commit()
    db.refresh(c)

    envoye = False
    if body.envoyer_identifiants:
        message = build_admissibilite(db, c.prenom, c.nom, c.login, mot_de_passe)
        background_tasks.add_task(send_email, c.email, *message)
        envoye = True
    return CandidatCreateOut(
        **CandidatOut.model_validate(c).model_dump(),
        login=c.login, password_provisoire=mot_de_passe, email_identifiants_envoye=envoye,
    )


@router.post("/{candidat_id}/envoyer-identifiants")
def envoyer_identifiants(candidat_id: int, db: Session = Depends(get_db)):
    """
    Fiche candidat, bouton « Envoyer les identifiants » : génère un nouveau mot de passe
    provisoire et l'envoie par email (Message-type ADMISSIBILITE). Même logique que pour
    les surveillants et examinateurs ; le mot de passe est aussi renvoyé pour affichage admin.
    """
    from app.core.auth import hash_password
    from app.services.email import build_admissibilite, send_email

    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")
    if not c.email:
        raise HTTPException(status_code=422, detail="Ce candidat n'a pas d'adresse email")
    mot_de_passe = generer_mot_de_passe()
    if not c.login:
        c.login = c.email
    c.password_hash = hash_password(mot_de_passe)
    c.mot_de_passe_provisoire = True
    c.reset_token = None
    c.reset_token_expires_at = None
    db.commit()
    email_sent = send_email(c.email, *build_admissibilite(db, c.prenom, c.nom, c.login, mot_de_passe))
    return {
        "nom": c.nom, "prenom": c.prenom, "email": c.email, "login": c.login,
        "plain_password": mot_de_passe, "email_sent": email_sent,
    }


@router.get("/{candidat_id}", response_model=CandidatDetailOut)
def get_candidat(candidat_id: int, db: Session = Depends(get_db)):
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat not found")
    return c


@router.put("/{candidat_id}", response_model=CandidatDetailOut)
def update_candidat(candidat_id: int, body: CandidatUpdate, db: Session = Depends(get_db)):
    """
    Modifie la fiche d'un candidat (onglet Candidats → Liste). Mêmes contrôles qu'à l'ajout.
    Si l'email change et servait d'identifiant, le login suit. L'établissement n'est
    recalculé que s'il change : un établissement importé absent du référentiel est conservé.
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat not found")

    ancien_email = (c.email or "").strip().lower()
    if body.email != ancien_email:
        doublon = db.query(Candidat).filter(
            Candidat.planning_id == c.planning_id, Candidat.id != c.id, func.lower(Candidat.email) == body.email,
        ).first()
        if doublon:
            raise HTTPException(status_code=409, detail=f"Un candidat avec l'adresse {body.email} existe déjà dans ce planning")
    login_suit = not c.login or c.login.strip().lower() == ancien_email
    if login_suit and body.email != (c.login or "").strip().lower():
        if db.query(Candidat).filter(Candidat.id != c.id, func.lower(Candidat.login) == body.email).first():
            raise HTTPException(status_code=409, detail=f"L'identifiant {body.email} est déjà utilisé par un autre candidat")

    data = body.model_dump()
    if (body.code_uai or None) != (c.code_uai or None):
        data.update(_infos_etablissement(body.code_uai, db) if body.code_uai
                    else dict(etablissement=None, ville_etablissement=None, departement_etablissement=None))
    if not data.get("classe"):
        data["classe"] = f"ECG - Maths approfondies et {body.profil}"
    for field, value in data.items():
        setattr(c, field, value)
    if login_suit:
        c.login = body.email
    db.commit()
    db.refresh(c)
    return c


@router.delete("/planning/{planning_id}/all", status_code=200)
def delete_all_candidats(planning_id: int, db: Session = Depends(get_db)):
    """Supprime tous les candidats d'un planning (désassigne les épreuves d'abord)."""
    candidats = db.query(Candidat).filter_by(planning_id=planning_id).all()
    count = len(candidats)
    candidat_ids = [c.id for c in candidats]
    if candidat_ids:
        db.query(Epreuve).filter(Epreuve.candidat_id.in_(candidat_ids)).update(
            {"candidat_id": None, "statut": "LIBRE"}, synchronize_session="fetch"
        )
        insc_ids = [i.id for i in db.query(Inscription.id).filter(Inscription.candidat_id.in_(candidat_ids)).all()]
        if insc_ids:
            db.query(InscriptionEpreuve).filter(InscriptionEpreuve.inscription_id.in_(insc_ids)).delete(synchronize_session="fetch")
        db.query(Inscription).filter(Inscription.candidat_id.in_(candidat_ids)).delete(synchronize_session="fetch")
        db.query(ListeAttente).filter(ListeAttente.candidat_id.in_(candidat_ids)).delete(synchronize_session="fetch")
        db.query(Note).filter(Note.candidat_id.in_(candidat_ids)).delete(synchronize_session="fetch")
        db.query(Candidat).filter_by(planning_id=planning_id).delete(synchronize_session="fetch")
    db.commit()
    return {"deleted": count}


def _supprimer_candidats(db: Session, candidat_ids: list[int]) -> int:
    """Supprime des candidats et tout ce qui leur est rattaché (cascade ORM manuelle)."""
    ids = [c.id for c in db.query(Candidat.id).filter(Candidat.id.in_(candidat_ids)).all()]
    if not ids:
        return 0
    # Désassigner les épreuves liées
    db.query(Epreuve).filter(Epreuve.candidat_id.in_(ids)).update(
        {"candidat_id": None, "statut": "LIBRE"}, synchronize_session="fetch"
    )
    insc_ids = [i.id for i in db.query(Inscription.id).filter(Inscription.candidat_id.in_(ids)).all()]
    if insc_ids:
        db.query(InscriptionEpreuve).filter(InscriptionEpreuve.inscription_id.in_(insc_ids)).delete(synchronize_session="fetch")
    db.query(Inscription).filter(Inscription.candidat_id.in_(ids)).delete(synchronize_session="fetch")
    db.query(ListeAttente).filter(ListeAttente.candidat_id.in_(ids)).delete(synchronize_session="fetch")
    db.query(Note).filter(Note.candidat_id.in_(ids)).delete(synchronize_session="fetch")
    db.query(Candidat).filter(Candidat.id.in_(ids)).delete(synchronize_session="fetch")
    return len(ids)


class SelectionIds(BaseModel):
    ids: List[int]


@router.post("/supprimer-selection")
def supprimer_selection(body: SelectionIds, db: Session = Depends(get_db)):
    """Supprime plusieurs candidats en une fois (cases cochées dans la liste)."""
    n = _supprimer_candidats(db, body.ids)
    db.commit()
    return {"deleted": n}


@router.delete("/{candidat_id}", status_code=204)
def delete_candidat(candidat_id: int, db: Session = Depends(get_db)):
    if not db.get(Candidat, candidat_id):
        raise HTTPException(status_code=404, detail="Candidat not found")
    _supprimer_candidats(db, [candidat_id])
    db.commit()


