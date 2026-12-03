-- One PostgreSQL server, two isolated databases with separate owners.
-- auth-service can never read payment_db and vice-versa (database-per-service).
-- In production these would be two separate managed instances.

CREATE USER auth_user WITH PASSWORD 'auth_pass';
CREATE DATABASE auth_db OWNER auth_user;

CREATE USER payment_user WITH PASSWORD 'payment_pass';
CREATE DATABASE payment_db OWNER payment_user;

REVOKE ALL ON DATABASE auth_db FROM PUBLIC;
REVOKE ALL ON DATABASE payment_db FROM PUBLIC;
