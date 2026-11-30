from datetime import datetime

from sqlalchemy import DateTime, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ConflitSignale(Base):
    """
    Conflit d'établissement déjà signalé dans la cloche admin (services/alertes_conflits.py),
    pour ne pas le notifier deux fois. Clé « épreuve:candidat:examinateur ». Supprimé quand
    le conflit disparaît : s'il réapparaît, il est signalé de nouveau.
    """

    __tablename__ = "conflit_signale"

    id: Mapped[int] = mapped_column(primary_key=True)
    cle: Mapped[str] = mapped_column(String(60), nullable=False, unique=True)
    signale_le: Mapped[datetime] = mapped_column(DateTime, nullable=False)  # UTC sans fuseau
