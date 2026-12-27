---
'@substrat-run/contracts': minor
---

A region's health answer has a state `incomplete`: a node that needs the region's addresses and does not have them yet.
It also has `egress-closed`: a node whose network does not refuse the ranges that must stay shut, the region's own nodes' addresses among them.
It also exports `nodeDenyFile`, `isPublicAddress`, `clusterAddressesOf` and the fixed deny ranges: the text of a region node's deny file and its two environment values, made from one list of node addresses.
