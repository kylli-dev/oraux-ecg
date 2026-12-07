from datetime import datetime

from sqlalchemy import DateTime, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class IncoherenceSignalee(Base):
    """
    Incohérence d'affectation déjà signalée dans la cloche admin
    (services/alertes_incoherences.py), pour ne pas la notifier deux fois. Supprimée quand
    l'incohérence disparaît : si elle réapparaît, elle est signalée de nouveau.
    """

    __tablename__ = "incoherence_signalee"

    id: Mapped[int] = mapped_column(primary_key=True)
    cle: Mapped[str] = mapped_column(String(80), nullable=False, unique=True)
    signale_le: Mapped[datetime] = mapped_column(DateTime, nullable=False)  # UTC sans fuseau
