---
"@thomasfosterau/effect-document": minor
---

Document nodes, resources and errors are branded, so an object literal with a node's fields no longer type-checks as that node: build it with its class or constructor. Their numbers must be finite, except a `CellNumber`'s value, so `NaN` or `Infinity` in a span, size, width, height, position, list start or attribute is refused when the node is built or decoded. A number in a PPTX list or placeholder, an A1 reference or a PDF list label that is too long to be finite is treated as unreadable.
