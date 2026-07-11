# Policy engine

This package implements Bastion policy language version 1 as a pure deterministic TypeScript
library. Evaluation performs no database, network, filesystem, environment, clock, randomness, or
logging work. Documents and inputs must pass the exported bounded validators before evaluation.

Policy content hashes use SHA-256 over canonical JSON. They identify and check content integrity;
they are not signatures or proof of authorship.
