from datetime import date, datetime, time
from pydantic import BaseModel, Field, field_validator
from typing import Optional


ALLOWED_STATUS = {"BROUILLON", "OUVERT", "CLOS"}

class PlanningCreate(BaseModel):
    nom: str = Field(min_length=1, max_length=255)

    date_debut: date
    date_fin: date

    date_ouverture_inscriptions: datetime
    date_fermeture_inscriptions: datetime

    statut: str = "BROUILLON"

    # Mêmes réglages que la fenêtre « Modifier le planning » (valeurs par défaut identiques
    # à celles du modèle Planning)
    heure_previs: time = time(16, 0)
    envoyer_convocations: bool = True
    interdire_modification_candidat: bool = False
    interdire_changement_creneau: bool = False
    delai_fermeture_jours: Optional[int] = Field(default=None, ge=1, le=365)
    exigence_publication: str = Field(default="COMPLETE", pattern="^(COMPLETE|SALLE|AUCUNE)$")

    @field_validator("statut")
    @classmethod
    def validate_statut(cls, v: str) -> str:
        if v not in ALLOWED_STATUS:
            raise ValueError(f"statut must be one of {sorted(ALLOWED_STATUS)}")
        return v

    @field_validator("date_fin")
    @classmethod
    def validate_dates_planning(cls, date_fin: date, info):
        date_debut = info.data.get("date_debut")
        if date_debut and not (date_debut < date_fin):
            raise ValueError("date_debut must be < date_fin")
        return date_fin

    @field_validator("date_fermeture_inscriptions")
    @classmethod
    def validate_dates_inscriptions(cls, fermeture: datetime, info):
        ouverture = info.data.get("date_ouverture_inscriptions")
        if ouverture and not (ouverture < fermeture):
            raise ValueError("date_ouverture_inscriptions must be < date_fermeture_inscriptions")
        return fermeture


class PlanningOut(BaseModel):
    id: int
    nom: str
    date_debut: date
    date_fin: date
    date_ouverture_inscriptions: datetime
    date_fermeture_inscriptions: datetime
    statut: str
    heure_previs: Optional[time] = None
    envoyer_convocations: bool = True
    interdire_modification_candidat: bool = False
    interdire_changement_creneau: bool = False
    delai_fermeture_jours: Optional[int] = None
    date_fermeture_auto: Optional[date] = None  # date_fin + délai (calculée)
    exigence_publication: str = "COMPLETE"

    class Config:
        from_attributes = True


class PlanningUpdate(BaseModel):
    nom: Optional[str] = Field(default=None, min_length=1, max_length=255)
    date_debut: Optional[date] = None
    date_fin: Optional[date] = None
    date_ouverture_inscriptions: Optional[datetime] = None
    date_fermeture_inscriptions: Optional[datetime] = None
    statut: Optional[str] = None
    heure_previs: Optional[time] = None
    envoyer_convocations: Optional[bool] = None
    interdire_modification_candidat: Optional[bool] = None
    interdire_changement_creneau: Optional[bool] = None
    # null explicite = pas de fermeture automatique (voir update_planning)
    delai_fermeture_jours: Optional[int] = Field(default=None, ge=1, le=365)
    # Affectations exigées avant de proposer un créneau aux candidats (services/publication.py)
    exigence_publication: Optional[str] = Field(default=None, pattern="^(COMPLETE|SALLE|AUCUNE)$")

    @field_validator("statut")
    @classmethod
    def validate_statut(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        if v not in ALLOWED_STATUS:
            raise ValueError(f"statut must be one of {sorted(ALLOWED_STATUS)}")
        return v
