"""
Conflits d'établissement signalés dans la cloche admin.

Un conflit (candidat et examinateur du même lycée sur une épreuve, voir api/conflits.py)
peut naître de nombreuses actions (inscription par le candidat ou l'admin, affectation d'un
examinateur, import…). Plutôt que de brancher chacune, la cloche appelle
signaler_nouveaux_conflits à chaque actualisation : les conflits pas encore signalés
donnent UNE notification (regroupée s'il y en a plusieurs, pour limiter les emails).
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import BackgroundTasks
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.conflit_signale import ConflitSignale
from app.services.notifications import notifier_admins


def _cle(c) -> str:
    return f"{c.epreuve_id}:{c.candidat_id}:{c.examinateur_id}"


def _ligne(c) -> str:
    return (
        f"{c.candidat_prenom} {c.candidat_nom} et l'examinateur·rice {c.examinateur_prenom} "
        f"{c.examinateur_nom} (même établissement, UAI {c.code_uai}) — {c.matiere} le "
        f"{c.date.strftime('%d/%m/%Y')} à {c.heure_debut}"
    )


def signaler_nouveaux_conflits(db: Session, background_tasks: BackgroundTasks) -> int:
    """Notifie les conflits pas encore signalés ; oublie ceux qui ont disparu. Retourne le
    nombre de nouveaux conflits signalés. Fait son propre commit."""
    from app.api.conflits import detect_conflits

    actuels = {_cle(c): c for c in detect_conflits(db)}
    deja = {s.cle: s for s in db.query(ConflitSignale).all()}

    # Conflit résolu : on l'oublie, pour le signaler de nouveau s'il réapparaît
    for cle, s in deja.items():
        if cle not in actuels:
            db.delete(s)

    nouveaux = [c for cle, c in actuels.items() if cle not in deja]
    if nouveaux:
        maintenant = datetime.now(timezone.utc).replace(tzinfo=None)
        for c in nouveaux:
            db.add(ConflitSignale(cle=_cle(c), signale_le=maintenant))
        plannings = {c.planning_id for c in nouveaux}
        if len(nouveaux) == 1:
            c = nouveaux[0]
            titre = f"Conflit d'établissement : {c.candidat_prenom} {c.candidat_nom}"
            message = f"Conflit d'établissement détecté : {_ligne(c)}."
        else:
            titre = f"{len(nouveaux)} nouveaux conflits d'établissement"
            message = "Conflits d'établissement détectés : " + " ; ".join(_ligne(c) for c in nouveaux) + "."
        notifier_admins(
            db, background_tasks, "CONFLIT", titre=titre, message=message,
            planning_id=next(iter(plannings)) if len(plannings) == 1 else None,
            candidat_id=nouveaux[0].candidat_id if len(nouveaux) == 1 else None,
        )

    try:
        db.commit()
    except IntegrityError:
        # Deux actualisations simultanées ont signalé le même conflit : l'autre l'a déjà fait
        db.rollback()
        background_tasks.tasks.clear()
        return 0
    return len(nouveaux)
