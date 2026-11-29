from typing import Literal, Optional
from pydantic import BaseModel, Field

Role = Literal["admin", "super_admin"]


class AdminLoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1)
    captcha: Optional[str] = None


class AdminChangePasswordIn(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    current_password: str = Field(min_length=1)
    new_password: str = Field(min_length=1)


class AdminCreate(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1)
    role: Role = "admin"
    email: Optional[str] = Field(default=None, max_length=255)


class AdminUpdate(BaseModel):
    password: Optional[str] = Field(default=None)
    actif: Optional[bool] = None
    role: Optional[Role] = None
    # "" pour retirer l'adresse
    email: Optional[str] = Field(default=None, max_length=255)


class AdminMotDePasseOublieIn(BaseModel):
    # nom d'utilisateur OU adresse email
    identifiant: str = Field(min_length=1, max_length=255)
    captcha: Optional[str] = None


class AdminReinitialiserIn(BaseModel):
    token: str = Field(min_length=1)
    new_password: str = Field(min_length=1)


class AdminOut(BaseModel):
    id: int
    username: str
    actif: bool
    role: Role
    must_change_password: bool
    email: Optional[str] = None

    class Config:
        from_attributes = True
