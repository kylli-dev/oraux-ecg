"""
Salles et surveillants par défaut, par matière ET par jury (journées dédoublées).

Rang du jury : parmi les épreuves d'un même créneau (même date, matière, heure de début),
dans l'ordre de création (Epreuve.id) — le même calcul que l'écran « Salles & surveillants »
(liste triée par date, heure, id). Une journée simple n'a que des jurys #1.

Un jury sans ligne de défaut ne reçoit rien : il n'hérite jamais du jury #1, ce qui mettrait
deux jurys dans la même salle, avec le même surveillant, au même moment.
"""
from __future__ import annotations

from typing import Dict, Iterable, Tuple

from sqlalchemy.orm import Session

from app.models.demi_journee import DemiJournee
from app.models.epreuve import Epreuve
from app.models.planning_salle_defaut import PlanningMatiereSalleDefaut

CHAMPS = ("salle_id", "salle_preparation_id", "surveillant_id", "surveillant2_id")


def rangs_jury(db: Session, planning_id: int, epreuves: Iterable[Epreuve]) -> Dict[int, int]:
    """{epreuve.id: rang du jury} pour les épreuves données. Le rang est calculé avec toutes
    les épreuves du planning aux mêmes dates (les jurys parallèles peuvent avoir été créés à
    part, ex. « + Triplet »)."""
    epreuves = list(epreuves)
    if not epreuves:
        return {}
    dj_ids = {e.demi_journee_id for e in epreuves}
    dates = {d for (d,) in db.query(DemiJournee.date).filter(DemiJournee.id.in_(dj_ids))}
    lignes = (
        db.query(Epreuve.id, DemiJournee.date, Epreuve.matiere, Epreuve.heure_debut)
        .join(DemiJournee, DemiJournee.id == Epreuve.demi_journee_id)
        .filter(DemiJournee.planning_id == planning_id, DemiJournee.date.in_(dates))
        .order_by(DemiJournee.date, Epreuve.heure_debut, Epreuve.id)
        .all()
    )
    compte: Dict[tuple, int] = {}
    rangs: Dict[int, int] = {}
    for eid, d, matiere, heure in lignes:
        cle = (d, matiere, heure)
        compte[cle] = compte.get(cle, 0) + 1
        rangs[eid] = compte[cle]
    return rangs


def defauts_par_jury(db: Session, planning_id: int) -> Dict[Tuple[str, int], PlanningMatiereSalleDefaut]:
    return {
        (r.matiere, r.jury or 1): r
        for r in db.query(PlanningMatiereSalleDefaut).filter_by(planning_id=planning_id).all()
    }


def appliquer_aux_nouvelles(db: Session, planning_id: int, epreuves: Iterable[Epreuve]) -> None:
    """Remplit les épreuves qui viennent d'être créées (génération, ajout) avec les défauts
    de leur jury. Les épreuves doivent avoir un id (flush fait)."""
    defauts = defauts_par_jury(db, planning_id)
    if not defauts:
        return
    epreuves = list(epreuves)
    rangs = rangs_jury(db, planning_id, epreuves)
    for e in epreuves:
        d = defauts.get((e.matiere, rangs.get(e.id, 1)))
        if not d:
            continue
        for c in CHAMPS:
            valeur = getattr(d, c)
            if valeur is not None:
                setattr(e, c, valeur)
