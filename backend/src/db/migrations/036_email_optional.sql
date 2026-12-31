-- Réglages › Utilisateurs: an account can be made without an e-mail (it signs in with its name)
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
