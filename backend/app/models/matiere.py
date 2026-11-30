from sqlalchemy import String, Boolean, true
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Matiere(Base):
    __tablename__ = "matiere"

    id: Mapped[int] = mapped_column(primary_key=True)
    intitule: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Planche (sujet) exigée pour ouvrir un créneau de cette matière aux candidats
    planche_requise: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
