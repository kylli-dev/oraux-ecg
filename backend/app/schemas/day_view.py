from datetime import date, time
from typing import List, Optional
from pydantic import BaseModel


class DayEpreuveOut(BaseModel):
    id: int
    matiere: str
    heure_debut: time
    heure_fin: time
    statut: str
    candidat_id: Optional[int] = None
    candidat_nom: Optional[str] = None
    candidat_prenom: Optional[str] = None
    examinateur_id: Optional[int] = None
    examinateur_nom: Optional[str] = None
    examinateur_prenom: Optional[str] = None
    examinateur2_nom: Optional[str] = None
    examinateur2_prenom: Optional[str] = None
    surveillant_id: Optional[int] = None
    surveillant_nom: Optional[str] = None
    surveillant_prenom: Optional[str] = None
    surveillant2_nom: Optional[str] = None
    surveillant2_prenom: Optional[str] = None
    preparation_minutes: Optional[int] = None
    salle_intitule: Optional[str] = None
    salle_preparation_intitule: Optional[str] = None
    planche_id: Optional[int] = None
    planche_nom: Optional[str] = None
    planche_couleur: Optional[str] = None  # choisie par l'admin ; None = couleur automatique
    # Pointage du surveillant le jour J : heure d'arrivée (ISO UTC) et incident signalé
    presence_le: Optional[str] = None
    incident: Optional[str] = None
    incident_par: Optional[str] = None

    class Config:
        from_attributes = True


class DayDemiJourneeOut(BaseModel):
    id: int
    type: str
    heure_debut: time
    heure_fin: time
    epreuves: List[DayEpreuveOut]
    journee_type_id: Optional[int] = None
    journee_type_nom: Optional[str] = None
    gabarit_applique_le: Optional[str] = None  # ISO UTC (suffixe Z)


class DayViewOut(BaseModel):
    planning_id: int
    date: date
    demi_journees: List[DayDemiJourneeOut]
