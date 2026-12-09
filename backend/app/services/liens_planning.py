"""
Lien intervenant ↔ planning créé automatiquement à l'affectation.

Examinateurs et surveillants sont globaux ; leur statut pour un planning (« Actif ce
planning », « Inactif », « Non associé ») vient des tables examinateur_planning et
surveillant_planning. Ces liens n'étaient créés que par l'import Excel ou par un clic sur
le badge : un intervenant ajouté à la main puis affecté à des épreuves restait « Non
associé » malgré ses affectations.

Un écouteur before_flush pose donc le lien (actif) dès qu'une épreuve reçoit un
examinateur ou un surveillant, quel que soit l'écran ou la route utilisés. Un lien déjà
présent n'est jamais modifié : un intervenant désactivé à la main le reste.
"""
from sqlalchemy import event, select
from sqlalchemy.orm import Session

CHAMPS = {
    "examinateur": ("examinateur_id", "examinateur2_id"),
    "surveillant": ("surveillant_id", "surveillant2_id"),
}


def _poser_liens(session: Session, _contexte, _instances) -> None:
    from app.models.demi_journee import DemiJournee
    from app.models.epreuve import Epreuve
    from app.models.examinateur_planning import ExaminateurPlanning
    from app.models.surveillant_planning import SurveillantPlanning

    epreuves = [o for o in list(session.new) + list(session.dirty) if isinstance(o, Epreuve)]
    if not epreuves:
        return
    # (rôle, intervenant, demi-journée) à rattacher
    voulus = {
        (role, getattr(e, champ), e.demi_journee_id)
        for e in epreuves
        for role, champs in CHAMPS.items()
        for champ in champs
        if getattr(e, champ) is not None and e.demi_journee_id is not None
    }
    if not voulus:
        return
    with session.no_autoflush:
        dj_ids = {dj for _, _, dj in voulus}
        planning_de = dict(session.execute(
            select(DemiJournee.id, DemiJournee.planning_id).where(DemiJournee.id.in_(dj_ids))
        ).all())
        for role, modele, colonne in (
            ("examinateur", ExaminateurPlanning, ExaminateurPlanning.examinateur_id),
            ("surveillant", SurveillantPlanning, SurveillantPlanning.surveillant_id),
        ):
            paires = {(i, planning_de[dj]) for r, i, dj in voulus if r == role and dj in planning_de}
            if not paires:
                continue
            existants = set(session.execute(
                select(colonne, modele.planning_id).where(
                    colonne.in_({i for i, _ in paires}),
                    modele.planning_id.in_({p for _, p in paires}),
                )
            ).all())
            # Liens ajoutés dans cette même session, pas encore en base
            existants |= {
                (getattr(o, colonne.key), o.planning_id) for o in session.new if isinstance(o, modele)
            }
            for i, p in paires - existants:
                session.add(modele(**{colonne.key: i, "planning_id": p, "actif": True}))


def installer_liens_planning() -> None:
    if not event.contains(Session, "before_flush", _poser_liens):
        event.listen(Session, "before_flush", _poser_liens)


# Rattrapage au démarrage : liens manquants des affectations déjà en base
SQL_RATTRAPAGE = [
    f"""INSERT INTO {table} ({col}, planning_id, actif)
        SELECT DISTINCT e.{champ}, dj.planning_id, TRUE
        FROM epreuve e JOIN demi_journee dj ON dj.id = e.demi_journee_id
        WHERE e.{champ} IS NOT NULL
        ON CONFLICT ({col}, planning_id) DO NOTHING"""
    for table, col, champs in (
        ("examinateur_planning", "examinateur_id", CHAMPS["examinateur"]),
        ("surveillant_planning", "surveillant_id", CHAMPS["surveillant"]),
    )
    for champ in champs
]
