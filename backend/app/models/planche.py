from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Integer, LargeBinary, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class Planche(Base):
    __tablename__ = "planche"

    id: Mapped[int] = mapped_column(primary_key=True)
    nom: Mapped[str] = mapped_column(String(200), nullable=False)
    fichier_path: Mapped[str] = mapped_column(String(500), nullable=False)
    # Chargé seulement quand on le lit (deferred) : sans cela, chaque requête qui touche
    # une planche — liste des épreuves d'un planning, planning d'un surveillant… — montait
    # tous les PDF en mémoire pour n'en afficher que le nom, et faisait dépasser au
    # serveur sa limite de mémoire.
    fichier_data: Mapped[Optional[bytes]] = mapped_column(LargeBinary, nullable=True, deferred=True)

    matiere_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("matiere.id", ondelete="SET NULL"), nullable=True
    )
    examinateur_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("examinateur.id", ondelete="SET NULL"), nullable=True
    )
    # Planning auquel la planche est rattachée : elle n'est proposée qu'aux épreuves de ce
    # planning. NULL = planche antérieure non encore rattachée (proposée partout).
    planning_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("planning.id", ondelete="SET NULL"), nullable=True, index=True
    )
    statut: Mapped[str] = mapped_column(String(20), default="ACTIF", nullable=False)
    # Couleur choisie par l'admin (#RRGGBB) ; NULL = couleur automatique dérivée de l'id
    couleur: Mapped[Optional[str]] = mapped_column(String(7), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, nullable=False
    )

    matiere = relationship("Matiere", foreign_keys=[matiere_id])
    examinateur = relationship("Examinateur", foreign_keys=[examinateur_id])
