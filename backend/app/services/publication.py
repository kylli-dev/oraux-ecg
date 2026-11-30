"""
Publication des épreuves aux candidats : une épreuve LIBRE n'est proposée aux candidats
(portail : triplets, inscription, liste d'attente) que si elle a une salle, un examinateur,
un surveillant et une planche (sujet). La planche n'est exigée que pour les matières où elle
est obligatoire (Matiere.planche_requise, réglable dans Paramétrages > Matières).
L'admin, lui, peut toujours inscrire un candidat sur n'importe quel créneau.
"""
from __future__ import annotations

from typing import List, Optional, Set

from sqlalchemy import and_, false, func, or_, select
from sqlalchemy.orm import Session, object_session

from app.models.epreuve import Epreuve
from app.models.matiere import Matiere

_CLE_CACHE = "matieres_sans_planche"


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


def planche_requise(e, sans_planche: Optional[Set[str]] = None) -> bool:
    if sans_planche is None:
        db = object_session(e)
        sans_planche = matieres_sans_planche(db) if db is not None else set()
    return _cle_matiere(e.matiere) not in sans_planche


def manques_publication(e, sans_planche: Optional[Set[str]] = None) -> List[str]:
    """Ce qui manque à une épreuve pour être proposée aux candidats (vide = publiable)."""
    manques = []
    if not e.salle_id:
        manques.append("salle")
    if not (e.examinateur_id or e.examinateur2_id):
        manques.append("examinateur")
    if not (e.surveillant_id or e.surveillant2_id):
        manques.append("surveillant")
    if not e.planche_id and planche_requise(e, sans_planche):
        manques.append("planche")
    return manques


def epreuve_publiable(e) -> bool:
    return not manques_publication(e)


def condition_publiable():
    """Même règle que epreuve_publiable, en condition SQL (filtre de requête)."""
    sans_planche = select(func.lower(func.trim(Matiere.intitule))).where(
        Matiere.planche_requise == false()
    )
    return and_(
        Epreuve.salle_id.isnot(None),
        or_(Epreuve.examinateur_id.isnot(None), Epreuve.examinateur2_id.isnot(None)),
        or_(Epreuve.surveillant_id.isnot(None), Epreuve.surveillant2_id.isnot(None)),
        or_(
            Epreuve.planche_id.isnot(None),
            func.lower(func.trim(Epreuve.matiere)).in_(sans_planche),
        ),
    )
