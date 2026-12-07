"""Notifications de l'espace admin (cloche) — écrites par services/notifications.py."""
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.orm import Query as RequeteSQL, Session

from app.core.admin_guard import require_admin
from app.db.deps import get_db
from app.models.notification_admin import NotificationAdmin
from app.services.alertes_conflits import signaler_nouveaux_conflits
from app.services.alertes_incoherences import signaler_nouvelles_incoherences
from app.services.alertes_creneaux import compter_creneaux_urgents, signaler_creneaux_incomplets

router = APIRouter(
    prefix="/admin/notifications",
    tags=["notifications"],
    dependencies=[Depends(require_admin)],
)


class NotificationOut(BaseModel):
    id: int
    date: str  # ISO UTC
    type: str
    titre: str
    message: str
    planning_id: Optional[int] = None
    candidat_id: Optional[int] = None
    lue: bool
    nombre: int = 1


class NotificationsOut(BaseModel):
    non_lues: int
    notifications: List[NotificationOut]
    # Deux onglets dans la cloche : alertes métier (liste d'attente…) et activité des admins
    non_lues_metier: int = 0
    non_lues_activite: int = 0
    super_admin: bool = False  # l'onglet Activité n'existe que pour les super-admins


def _maintenant() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _visibles(db: Session, role: Optional[str], admin_id: Optional[str]) -> RequeteSQL:
    """Notifications que voit l'admin connecté (rôle et id transmis par le proxy Next.js) :
    les alertes d'activité seulement pour les super-admins, et jamais sur leurs propres actions."""
    q = db.query(NotificationAdmin)
    if role != "super_admin":
        return q.filter(NotificationAdmin.reservee_super_admin.is_(False))
    if admin_id and admin_id.isdigit():
        q = q.filter(or_(NotificationAdmin.acteur_admin_id.is_(None), NotificationAdmin.acteur_admin_id != int(admin_id)))
    return q


def _categorie(q: RequeteSQL, categorie: Optional[str]) -> RequeteSQL:
    """« activite » : alertes d'activité des admins ; « metier » : tout le reste ; sinon tout."""
    if categorie == "activite":
        return q.filter(NotificationAdmin.type == "ACTIVITE")
    if categorie == "metier":
        return q.filter(NotificationAdmin.type != "ACTIVITE")
    return q


@router.get("/creneaux-urgents")
def creneaux_urgents(db: Session = Depends(get_db)):
    """Nombre de créneaux urgents à compléter (pastille du menu, permanente tant qu'il y en a)."""
    return compter_creneaux_urgents(db)


@router.get("/", response_model=NotificationsOut)
def lister(
    background_tasks: BackgroundTasks,
    limite: int = Query(30, ge=1, le=200),
    categorie: Optional[str] = Query(None, pattern="^(metier|activite)$"),
    x_admin_role: Optional[str] = Header(default=None),
    x_admin_id: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    """Les plus récentes d'abord (d'une catégorie, ou toutes), et le nombre de non lues."""
    # Nouveaux conflits d'établissement → notification CONFLIT (jamais bloquant pour la cloche)
    try:
        signaler_nouveaux_conflits(db, background_tasks)
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        print(f"[notifications] vérification des conflits impossible : {exc}", flush=True)
    # Incohérences d'affectation (salle, examinateur, surveillant en double) → INCOHERENCE
    try:
        signaler_nouvelles_incoherences(db, background_tasks)
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        print(f"[notifications] vérification des incohérences impossible : {exc}", flush=True)
    # Rappel quotidien « Créneaux à compléter » par planning ouvert (cloche seulement)
    try:
        signaler_creneaux_incomplets(db, background_tasks)
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        print(f"[notifications] vérification des créneaux à compléter impossible : {exc}", flush=True)
    visibles = lambda: _visibles(db, x_admin_role, x_admin_id)
    lignes = _categorie(visibles(), categorie).order_by(NotificationAdmin.created_at.desc(), NotificationAdmin.id.desc()).limit(limite).all()
    non_lues_q = lambda c: _categorie(visibles(), c).filter(NotificationAdmin.lue_le.is_(None)).count()
    non_lues_metier = non_lues_q("metier")
    non_lues_activite = non_lues_q("activite")
    return NotificationsOut(
        non_lues=non_lues_metier + non_lues_activite,
        non_lues_metier=non_lues_metier,
        non_lues_activite=non_lues_activite,
        super_admin=x_admin_role == "super_admin",
        notifications=[
            NotificationOut(
                id=n.id, date=n.created_at.replace(tzinfo=timezone.utc).isoformat(), type=n.type,
                titre=n.titre, message=n.message, planning_id=n.planning_id,
                candidat_id=n.candidat_id, lue=n.lue_le is not None, nombre=n.nombre or 1,
            )
            for n in lignes
        ],
    )


@router.post("/{notification_id}/lue", status_code=204)
def marquer_lue(notification_id: int, db: Session = Depends(get_db)):
    n = db.get(NotificationAdmin, notification_id)
    if not n:
        raise HTTPException(status_code=404, detail="Notification introuvable")
    if n.lue_le is None:
        n.lue_le = _maintenant()
        db.commit()


@router.post("/tout-lu", status_code=204)
def tout_marquer_lu(
    categorie: Optional[str] = Query(None, pattern="^(metier|activite)$"),
    x_admin_role: Optional[str] = Header(default=None),
    x_admin_id: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    _categorie(_visibles(db, x_admin_role, x_admin_id), categorie).filter(NotificationAdmin.lue_le.is_(None)).update(
        {NotificationAdmin.lue_le: _maintenant()}, synchronize_session=False
    )
    db.commit()
