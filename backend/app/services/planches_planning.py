"""
Rattachement des planches à un planning (Planche.planning_id).

Les planches importées avant cette notion n'ont pas de planning : au démarrage, on les
rattache au planning des épreuves auxquelles elles sont assignées quand il est unique,
sinon — s'il n'existe qu'un seul planning — à celui-ci. Les autres restent « à rattacher »
(proposées sur tous les plannings) jusqu'à ce que l'admin choisisse.
"""

_PLANNINGS_DE_LA_PLANCHE = (
    "FROM epreuve e JOIN demi_journee dj ON dj.id = e.demi_journee_id "
    "WHERE e.planche_id = planche.id"
)

SQL_RATTACHEMENT = [
    # 1. D'après les assignations, quand elles sont toutes sur le même planning
    "UPDATE planche SET planning_id = (SELECT MIN(dj.planning_id) " + _PLANNINGS_DE_LA_PLANCHE + ") "
    "WHERE planning_id IS NULL "
    "AND (SELECT COUNT(DISTINCT dj.planning_id) " + _PLANNINGS_DE_LA_PLANCHE + ") = 1",
    # 2. Un seul planning en base : toutes les planches restantes y sont rattachées
    "UPDATE planche SET planning_id = (SELECT MIN(id) FROM planning) "
    "WHERE planning_id IS NULL AND (SELECT COUNT(*) FROM planning) = 1",
]


def verifier_planning_planche(db, planche, epreuve) -> None:
    """Refuse d'assigner à une épreuve une planche rattachée à un autre planning."""
    from fastapi import HTTPException
    from app.models.demi_journee import DemiJournee
    from app.models.planning import Planning
    if planche.planning_id is None:
        return
    dj = db.get(DemiJournee, epreuve.demi_journee_id)
    if dj is not None and dj.planning_id != planche.planning_id:
        p = db.get(Planning, planche.planning_id)
        raise HTTPException(
            status_code=400,
            detail=f"La planche « {planche.nom} » est rattachée au planning « {p.nom if p else planche.planning_id} » : "
                   "elle ne peut pas être assignée à une épreuve d'un autre planning.",
        )
