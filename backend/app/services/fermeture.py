"""
Fermeture d'un planning (statut CLOS), manuelle ou automatique.

Fermeture automatique : Planning.delai_fermeture_jours (champ « Délai de fermeture » de la
fenêtre Modifier le planning). Le planning passe de OUVERT à CLOS le jour
date_fin + délai (heure de Paris). Le passage est fait à la lecture (liste des plannings
côté admin) ; le portail candidat, lui, se fie à `planning_clos`, qui tient compte de
l'échéance même si personne n'a encore ouvert l'admin.

Planning clos, côté candidat : plus d'inscription, de changement de créneau ni de
désinscription ; les créneaux libres et la liste d'attente sont masqués. Seuls restent
consultables le créneau acquis et les notes.
"""
from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.models.planning import Planning

_PARIS = ZoneInfo("Europe/Paris")


def aujourdhui_paris() -> date:
    return datetime.now(tz=_PARIS).date()


def fermeture_auto_atteinte(p: Planning) -> bool:
    """Vrai si un délai est fixé et que la date de fermeture automatique est arrivée."""
    d = p.date_fermeture_auto
    return d is not None and aujourdhui_paris() >= d


def planning_clos(p: Planning) -> bool:
    """Planning fermé pour le candidat : fermé à la main, ou échéance automatique atteinte."""
    return p.statut == "CLOS" or (p.statut == "OUVERT" and fermeture_auto_atteinte(p))


def appliquer_fermeture_auto(db: Session, plannings: list[Planning]) -> None:
    """Passe en CLOS les plannings OUVERTS dont l'échéance automatique est atteinte."""
    modifies = False
    for p in plannings:
        if p.statut == "OUVERT" and fermeture_auto_atteinte(p):
            p.statut = "CLOS"
            modifies = True
    if modifies:
        db.commit()


def message_reouverture_impossible(p: Planning) -> str:
    return (
        f"Le planning s'est fermé automatiquement le {p.date_fermeture_auto.strftime('%d/%m/%Y')} "
        "(délai de fermeture après la date de fin). Pour le rouvrir, augmentez ou videz "
        "le délai de fermeture dans « Modifier le planning »."
    )
