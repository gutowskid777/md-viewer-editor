---
title: Inkstone feature tour
tags: [markdown, test]
---

# Inkstone feature tour

A paragraph with **bold**, *italic*, ~~struck~~, `inline code`, and a [link](https://commonmark.org). Bare links work too: https://example.com.

## Lists

- First bullet with enough words that it wraps onto a second visual line so the hanging indent can be checked properly in the window
- Second bullet
  - Nested bullet
    - Third level
1. Ordered one
2. Ordered two

- [x] Finished task
- [ ] Open task

> A quote, rendered with a quiet rule on the left.
> It spans two lines.

## Table

| Metric | Q3 | Q4 |
| :----- | -: | -: |
| Revenue | $1.2M | $1.6M |
| Users | 4,100 | 6,050 |

## Code

```python
def growth(a: float, b: float) -> float:
    """Percent change."""
    return (b - a) / a * 100
```

```js
const total = items.reduce((s, x) => s + x.price, 0);
```

## Math

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

## Diagram

```mermaid
graph LR
  A[Idea] --> B[Draft]
  B --> C[Ship]
```

---

Last line, no trailing newline.
