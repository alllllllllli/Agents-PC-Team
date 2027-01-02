# Qt compatibility types

This directory provides the C++ team model used by the Qt compatibility client. For coordination HTTP fields and enum values, see the [Rust contract definitions](../contracts-rs/README.md) and the [generated JSON Schema](../contracts-rs/schema/coordination.schema.json).

The Qt client checks roster and task detail responses with [validators generated from the schema](../../apps/client/src/coordination_contracts.generated.hpp). When editing the shared wire models, update the Rust definitions and [regenerate the schema and client code](../../CONTRIBUTING.md#update-coordination-contracts).
