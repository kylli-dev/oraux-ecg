from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ChangementANotifier(Base):
    """
    Salle ou horaire d'un créneau attribué modifié, en attente de l'email au candidat et à
    l'examinateur (services/changements.py). `avant` = état du créneau avant la modification
    (JSON) ; plusieurs lignes pour une même épreuve : la plus ancienne donne l'état de départ.
    Supprimé une fois traité (envoyé, ou rien à signaler).
    """

    __tablename__ = "changement_a_notifier"

    id: Mapped[int] = mapped_column(primary_key=True)
    epreuve_id: Mapped[int] = mapped_column(
        ForeignKey("epreuve.id", ondelete="CASCADE"), nullable=False, index=True
    )
    avant: Mapped[str] = mapped_column(Text, nullable=False)
    cree_le: Mapped[datetime] = mapped_column(DateTime, nullable=False)  # UTC sans fuseau
