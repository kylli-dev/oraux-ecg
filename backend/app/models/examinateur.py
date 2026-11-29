import json
import secrets
from sqlalchemy import Boolean, DateTime, String, Text, false
from sqlalchemy.orm import Mapped, mapped_column
from typing import Optional
from app.db.base import Base

def _gen_code() -> str:
    return secrets.token_hex(4).upper()

class Examinateur(Base):
    __tablename__ = "examinateur"

    id: Mapped[int] = mapped_column(primary_key=True)
    nom: Mapped[str] = mapped_column(String(100), nullable=False)
    prenom: Mapped[str] = mapped_column(String(100), nullable=False)
    email: Mapped[str] = mapped_column(String(255), nullable=False)

    # JSON list of matieres this examiner can handle
    matieres_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")

    # Établissement (code UAI — saisie libre)
    code_uai: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    etablissement: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)

    # Contact
    telephone: Mapped[Optional[str]] = mapped_column(String(30), nullable=True)
    commentaire: Mapped[Optional[str]] = mapped_column(String(1000), nullable=True)

    # Statut mobilisable dans le planning
    actif: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    # Code for the examiner portal (public access)
    code_acces: Mapped[str] = mapped_column(String(20), unique=True, nullable=False, default=_gen_code)

    # Connexion par email + mot de passe (en plus du code d'accès) et « mot de passe oublié »
    password_hash: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    # Mot de passe généré par l'admin (envoyé par email) : à changer dès la première connexion
    mot_de_passe_provisoire: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # Fin de validité du mot de passe provisoire (remplie automatiquement, cf. core/mot_de_passe.py)
    mot_de_passe_provisoire_expire_le: Mapped[Optional[DateTime]] = mapped_column(DateTime(timezone=True), nullable=True)
    reset_token: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    reset_token_expires_at: Mapped[Optional[DateTime]] = mapped_column(DateTime(timezone=True), nullable=True)

    @property
    def matieres(self):
        return json.loads(self.matieres_json or "[]")

    @matieres.setter
    def matieres(self, value):
        self.matieres_json = json.dumps(value or [])
