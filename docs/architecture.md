# Architecture

## System responsibilities

Agents-PC Team is organized around a lead agent and a set of fixed member agents. The customer-facing AI is the intake and communication surface. It captures the request, passes the request and relevant context to the lead agent, and relays progress or the accepted result to the customer.

The lead agent is responsible for turning requests into tasks, assigning work, coordinating dependencies, reviewing evidence, and deciding whether a task is complete. Fixed member agents execute assigned tasks on their available devices. A member may create temporary subagents when the assigned task benefits from parallel or specialized work. Temporary subagents inherit a parent task and report their result to the creating member.

## Components

### Customer entry point

Accepts customer requests and relays updates. It creates a request for the lead agent and does not independently coordinate the team.

### Lead-agent control plane

Owns the team roster, hierarchy, assignments, task dependencies, and acceptance decisions. It provides the main view for the lead agent and emits team events for other product surfaces.

### Windows and Android clients

Provides the customer-service conversation, team graph, task board, device availability, activity, approvals, and account session index. Both platforms load the same bundled HTML interface. The C++/Qt host sends view state and invokes business actions. Coordination requests, session files, and saved credentials are handled by the host.

### Coordination service

Stores and distributes tasks, manages handoffs and ownership, tracks leases and versions, and validates completion evidence. It is the durable task coordination boundary for member agents.

### Worker control service

Pairs devices, reports worker availability, and delivers assigned work to supported agent runtimes. It reports execution state and results back through the shared task contract.

### Connectivity provider

Provides a reachable service endpoint to paired devices. A transport provider can manage a Sakura FRP tunnel while the control plane authenticates product accounts and devices independently. FRP status reports transport availability; task ownership and acceptance remain service decisions.

### Runtime adapters

Translate the product's agent and task contracts to the APIs of supported agent runtimes. Runtime-specific details remain behind these adapters.

### Shared memory boundary

The owner can grant fixed members read access to specific OpenViking documents through their assigned tasks. Members can delegate a subset of those references to temporary subagents. Coordination checks the device, assignment, and active lease before returning each document. See [OpenViking task references](shared-memory.md).

### Session index boundary

Each device enumerates supported local session indexes and sends account-owned metadata records through the control plane. The index preserves source and device ownership. Local file paths and conversation contents remain available through the source-device adapter and are not part of the shared index contract.

## End-to-end request lifecycle

1. The customer-service AI records a request and sends it to the lead agent. It reads structured team state for progress and outstanding decisions.
2. The lead agent creates a parent task, identifies dependencies, and assigns work to fixed team members.
3. The coordination service persists each task and publishes assignment changes.
4. A worker on the selected device claims an assignment under a lease and starts the requested runtime.
5. The fixed member may create temporary subagent tasks that reference the parent task and the member as their creator.
6. Workers report progress, handoffs, and evidence through the coordination service.
7. The lead agent reviews the evidence and either accepts the result, requests changes, or reassigns the work.
8. The customer entry point relays the accepted result and relevant progress to the customer.
9. Each paired device synchronizes changed session-index metadata under the same account. The team client lists both devices' indexes and routes an open action to the device that owns the local session.

## Architectural boundaries

```mermaid
flowchart TB
    subgraph Clients
        Entry[Customer-facing AI]
        Mobile[Mobile client]
        Console[Lead-agent console]
    end
    subgraph Product contracts
        Contracts[Agent, device, task, and event contracts]
        Adapters[Runtime and transport adapters]
    end
    subgraph Services
        Coordination[Coordination service]
        Workers[Worker control service]
        Memory[Shared memory boundary]
    end
    subgraph Execution devices
        Member1[Fixed member agent]
        Member2[Fixed member agent]
        Subagents[Temporary subagents]
    end
    Entry --> Console
    Mobile --> Contracts
    Console --> Contracts
    Contracts --> Coordination
    Contracts --> Workers
    Coordination --> Workers
    Workers --> Adapters
    Adapters --> Member1
    Adapters --> Member2
    Member1 --> Subagents
    Member2 --> Subagents
    Member1 <--> Memory
    Member2 <--> Memory
    Console <--> Memory
```

The Qt client pairs with coordination, shows the live team roster and task state, and synchronizes account session indexes. The device worker supports Codex and OpenCode. The customer coordinator uses a local decision runtime to advance requests through clarification, dispatch, evidence review, and publication.

## Source mapping

The candidate upstream projects and their known boundaries are recorded in [Source inventory](source-inventory.md). The coordination service is now imported behind the new product folder and retains its compatibility tests. Client behavior, runtime execution, and product account/session APIs still need explicit adapters against the shared contracts.

## Deployment direction

The control plane runs on a server or always-on team device. The coordination service owns device enrollment, task state, evidence, and account session-index records. Each worker executes on its assigned device. Sakura FRP can forward the HTTPS listener over a TCP tunnel while coordination authenticates the devices and owner.
