"""
Contexte de la recherche globale de l'admin (Ctrl+K, frontend admin/RechercheGlobale.tsx) :
pour chaque candidat, son jour d'oral et ses examinateurs ; pour chaque examinateur, son
prochain et son dernier jour d'oral. Une seule requête, chargée à l'ouverture de la recherche.
"""
from collections import defaultdict
from datetime import date as Date, datetime
from typing import Dict, List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session, aliased

from app.core.admin_guard import require_admin
from app.db.deps import get_db
from app.models.demi_journee import DemiJournee
from app.models.epreuve import Epreuve
from app.models.examinateur import Examinateur

router = APIRouter(
    prefix="/admin/recherche",
    tags=["recherche"],
    dependencies=[Depends(require_admin)],
)

_PARIS = ZoneInfo("Europe/Paris")


class ExaminateurDuCandidat(BaseModel):
    matiere: str
    heure: str
    nom: str
    prenom: str


class ContexteCandidat(BaseModel):
    date: Date
    examinateurs: List[ExaminateurDuCandidat]


class JourExaminateur(BaseModel):
    date: Date
    nb_candidats: int


class ContexteExaminateur(BaseModel):
    prochain: Optional[JourExaminateur] = None  # aujourd'hui ou plus tard
    dernier: Optional[JourExaminateur] = None   # avant aujourd'hui


class ContexteRecherche(BaseModel):
    candidats: Dict[int, ContexteCandidat]
    examinateurs: Dict[int, ContexteExaminateur]


@router.get("/contexte", response_model=ContexteRecherche)
def contexte(db: Session = Depends(get_db)):
    ex1, ex2 = aliased(Examinateur), aliased(Examinateur)
    rows = (
        db.query(Epreuve, DemiJournee.date, ex1, ex2)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .outerjoin(ex1, Epreuve.examinateur_id == ex1.id)
        .outerjoin(ex2, Epreuve.examinateur2_id == ex2.id)
        .filter(Epreuve.statut.notin_(["ANNULEE"]))
        .all()
    )

    # Candidat → épreuves (son jour d'oral = la date la plus proche de ses épreuves)
    par_candidat: Dict[int, list] = defaultdict(list)
    # Examinateur → date → candidats
    par_examinateur: Dict[int, Dict[Date, set]] = defaultdict(lambda: defaultdict(set))
    for e, jour, a, b in rows:
        if e.candidat_id is None:
            continue
        par_candidat[e.candidat_id].append((jour, e, a, b))
        for x in (a, b):
            if x is not None:
                par_examinateur[x.id][jour].add(e.candidat_id)

    candidats: Dict[int, ContexteCandidat] = {}
    for cid, eps in par_candidat.items():
        jour = min(j for j, *_ in eps)
        exs = []
        for j, e, a, b in sorted(eps, key=lambda t: (t[0], t[1].heure_debut)):
            if j != jour:
                continue
            for x in (a, b):
                if x is not None:
                    exs.append(ExaminateurDuCandidat(
                        matiere=e.matiere, heure=str(e.heure_debut)[:5], nom=x.nom, prenom=x.prenom,
                    ))
        candidats[cid] = ContexteCandidat(date=jour, examinateurs=exs)

    aujourdhui = datetime.now(tz=_PARIS).date()
    examinateurs: Dict[int, ContexteExaminateur] = {}
    for xid, jours in par_examinateur.items():
        a_venir = sorted(j for j in jours if j >= aujourdhui)
        passes = sorted(j for j in jours if j < aujourdhui)
        examinateurs[xid] = ContexteExaminateur(
            prochain=JourExaminateur(date=a_venir[0], nb_candidats=len(jours[a_venir[0]])) if a_venir else None,
            dernier=JourExaminateur(date=passes[-1], nb_candidats=len(jours[passes[-1]])) if passes else None,
        )

    return ContexteRecherche(candidats=candidats, examinateurs=examinateurs)
