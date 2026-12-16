# Architecture

A map of the country, not an atlas. Record only what rarely changes: name files and types, don't
link them, and leave out how things work inside. The reviewer flags lines that no longer match the
code.

## Overview
<Five lines at most: what the system is, its main parts, how a request or user action flows
through them.>

## Codemap
<One line per module or folder: what lives there.>
- `<path/>`: <what it owns>

## Features
<One line per user-facing feature, with the files or types that own it. This is the feature map:
check it before planning a change, update it when a feature ships.>
- <Feature>: <entry point file or type>, <other key files>

## Invariants and boundaries
<Rules the code must never break, especially what may not depend on what.>
- <e.g. Views never call the network layer directly.>
