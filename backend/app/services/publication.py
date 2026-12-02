"""
Publication des épreuves aux candidats : une épreuve LIBRE n'est proposée aux candidats
(portail : triplets, inscription, liste d'attente) que si elle a les affectations exigées
par son planning (Planning.exigence_publication, réglage « Ouverture des créneaux aux
candidats » de la fenêtre Modifier le planning) :
- COMPLETE (par défaut) : salle, examinateur, surveillant et planche (sujet). La planche
  n'est exigée que pour les matières où elle est obligatoire (Matiere.planche_requise,
  réglable dans Paramétrages > Matières) ;
- SALLE : la salle seulement (examinateur, surveillant, planche affectés ensuite) ;
- AUCUNE : dès la création du créneau, avant toute affectation.
L'admin, lui, peut toujours inscrire un candidat sur n'importe quel créneau.
Règle dupliquée côté interface : manquesPublication (frontend admin _sections/commun.tsx).
"""
from __future__ import annotations

from typing import List, Optional, Set

from sqlalchemy import and_, false, func, or_, select, true
from sqlalchemy.orm import Session, object_session

from app.models.demi_journee import DemiJournee
from app.models.epreuve import Epreuve
from app.models.matiere import Matiere
from app.models.planning import Planning

_CLE_CACHE = "matieres_sans_planche"
_CLE_CACHE_EXIGENCE = "exigence_par_demi_journee"

# Affectations exigées selon le réglage du planning
EXIGENCES = {
    "COMPLETE": ("salle", "examinateur", "surveillant", "planche"),
    "SALLE": ("salle",),
    "AUCUNE": (),
}
EXIGENCE_DEFAUT = "COMPLETE"


def _elements(exigence: Optional[str]) -> tuple:
    return EXIGENCES.get(exigence or EXIGENCE_DEFAUT, EXIGENCES[EXIGENCE_DEFAUT])


def _cle_matiere(nom: Optional[str]) -> str:
    return (nom or "").strip().lower()


def matieres_sans_planche(db: Session) -> Set[str]:
    """Matières (libellés normalisés) pour lesquelles la planche n'est pas obligatoire.
    Mis en cache le temps de la session (une requête HTTP)."""
    cache = db.info.get(_CLE_CACHE)
    if cache is None:
        cache = {
            _cle_matiere(i)
            for (i,) in db.query(Matiere.intitule).filter(Matiere.planche_requise.is_(False)).all()
        }
        db.info[_CLE_CACHE] = cache
    return cache


def oublier_cache_matieres(db: Session) -> None:
    """À appeler quand le réglage d'une matière change dans la session en cours."""
    db.info.pop(_CLE_CACHE, None)


def _session(e) -> Optional[Session]:
    try:
        return object_session(e)
    except Exception:  # objet non lié à SQLAlchemy (créneau reconstitué)
        return None


def exigence_de(e) -> str:
    """Réglage de publication du planning de l'épreuve (mis en cache par demi-journée)."""
    db = _session(e)
    dj_id = getattr(e, "demi_journee_id", None)
    if db is None or dj_id is None:
        return EXIGENCE_DEFAUT
    cache = db.info.setdefault(_CLE_CACHE_EXIGENCE, {})
    if dj_id not in cache:
        row = (
            db.query(Planning.exigence_publication)
            .join(DemiJournee, DemiJournee.planning_id == Planning.id)
            .filter(DemiJournee.id == dj_id)
            .first()
        )
        cache[dj_id] = (row[0] if row else None) or EXIGENCE_DEFAUT
    return cache[dj_id]


def planche_requise(e, sans_planche: Optional[Set[str]] = None) -> bool:
    if sans_planche is None:
        db = _session(e)
        sans_planche = matieres_sans_planche(db) if db is not None else set()
    return _cle_matiere(e.matiere) not in sans_planche


def manques_publication(e, sans_planche: Optional[Set[str]] = None, exigence: Optional[str] = None) -> List[str]:
    """Ce qui manque à une épreuve pour être proposée aux candidats (vide = publiable).
    `exigence` : réglage du planning ; lu sur le planning de l'épreuve si absent."""
    exiges = _elements(exigence if exigence is not None else exigence_de(e))
    manques = []
    if "salle" in exiges and not e.salle_id:
        manques.append("salle")
    if "examinateur" in exiges and not (e.examinateur_id or e.examinateur2_id):
        manques.append("examinateur")
    if "surveillant" in exiges and not (e.surveillant_id or e.surveillant2_id):
        manques.append("surveillant")
    if "planche" in exiges and not e.planche_id and planche_requise(e, sans_planche):
        manques.append("planche")
    return manques


def epreuve_publiable(e) -> bool:
    return not manques_publication(e)


def condition_publiable(exigence: Optional[str] = None):
    """Même règle que epreuve_publiable, en condition SQL (filtre de requête).
    `exigence` : réglage du planning interrogé (Planning.exigence_publication)."""
    exiges = _elements(exigence)
    conditions = []
    if "salle" in exiges:
        conditions.append(Epreuve.salle_id.isnot(None))
    if "examinateur" in exiges:
        conditions.append(or_(Epreuve.examinateur_id.isnot(None), Epreuve.examinateur2_id.isnot(None)))
    if "surveillant" in exiges:
        conditions.append(or_(Epreuve.surveillant_id.isnot(None), Epreuve.surveillant2_id.isnot(None)))
    if "planche" in exiges:
        sans_planche = select(func.lower(func.trim(Matiere.intitule))).where(
            Matiere.planche_requise == false()
        )
        conditions.append(or_(
            Epreuve.planche_id.isnot(None),
            func.lower(func.trim(Epreuve.matiere)).in_(sans_planche),
        ))
    return and_(*conditions) if conditions else true()
