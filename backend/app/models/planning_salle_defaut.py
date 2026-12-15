from typing import Optional
from sqlalchemy import ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.db.base import Base


class PlanningMatiereSalleDefaut(Base):
    """Salles et surveillants par défaut d'un jury d'une matière, dans un planning.

    `jury` = rang du jury parmi les jurys parallèles d'un même créneau (1 = seul jury ou
    jury #1 d'une journée dédoublée, 2 = jury #2…), comme dans « Salles & surveillants ».
    Un jury sans ligne ici ne reçoit rien (il n'hérite pas du jury #1 : deux jurys dans la
    même salle au même moment)."""
    __tablename__ = "planning_matiere_salle_defaut"

    id: Mapped[int] = mapped_column(primary_key=True)
    planning_id: Mapped[int] = mapped_column(
        ForeignKey("planning.id", ondelete="CASCADE"), nullable=False
    )
    matiere: Mapped[str] = mapped_column(String(100), nullable=False)
    jury: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    salle_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("salle.id", ondelete="SET NULL"), nullable=True
    )
    salle_preparation_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("salle.id", ondelete="SET NULL"), nullable=True
    )
    surveillant_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("surveillant.id", ondelete="SET NULL"), nullable=True
    )
    surveillant2_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("surveillant.id", ondelete="SET NULL"), nullable=True
    )

    salle = relationship("Salle", foreign_keys=[salle_id])
    salle_preparation = relationship("Salle", foreign_keys=[salle_preparation_id])
    surveillant = relationship("Surveillant", foreign_keys=[surveillant_id])
    surveillant2 = relationship("Surveillant", foreign_keys=[surveillant2_id])

    __table_args__ = (
        UniqueConstraint("planning_id", "matiere", "jury", name="uq_planning_matiere_jury"),
    )
