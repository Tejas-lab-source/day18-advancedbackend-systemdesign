-- One database per service. A Postgres transaction cannot span two databases,
-- so this project has the same problem that real separate services have.
CREATE DATABASE flight;
CREATE DATABASE hotel;
CREATE DATABASE payment;
CREATE DATABASE orchestrator;
