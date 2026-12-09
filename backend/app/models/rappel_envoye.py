from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class RappelEnvoye(Base):
    """
    Email RAPPEL (J-2 ou J-1) déjà traité pour une inscription (services/rappels.py), pour
    ne jamais l'envoyer deux fois. La ligne est posée AVANT l'envoi : la contrainte d'unicité
    garantit qu'un seul processus l'envoie, même avec plusieurs serveurs. `envoye` dit si
    Brevo l'a accepté (False : échec, signalé dans la cloche admin, pas de nouvel essai).
    """

    __tablename__ = "rappel_envoye"

    id: Mapped[int] = mapped_column(primary_key=True)
    inscription_id: Mapped[int] = mapped_column(
        ForeignKey("inscription.id", ondelete="CASCADE"), nullable=False
    )
    jours: Mapped[int] = mapped_column(Integer, nullable=False)  # 2 = J-2, 1 = J-1
    traite_le: Mapped[datetime] = mapped_column(DateTime, nullable=False)  # UTC sans fuseau
    envoye: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    __table_args__ = (
        UniqueConstraint("inscription_id", "jours", name="uq_rappel_envoye"),
    )
