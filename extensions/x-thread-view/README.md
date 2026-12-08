# X Thread View

Opens a post and its nested replies in an inset drawer over the page, in X's own look and icons, without leaving where you are: X's route, the page and your scroll stay.

- A post's reply count (or a click on the post) opens its replies. Writing a reply moves to a reply control after the post's time.
- Each drawer floats with inset gaps (bottom: left, right and bottom; left/right: all four sides) as a soft floating sheet, a long pill swipe handle, large 36px rounded corners on all four sides, a faint edge and a soft shadow; the page behind is dimmed softly and blurred. On X's dark and dim themes the drawer uses X's raised surface colour so it stands out from the page.
- Drag toward the outside edge to dismiss that level (release past a threshold). The drawer snaps between about half the screen, about 75%, and full (with inset gaps). Back, Esc, or a click on the dimmed page closes one level.
- Placement defaults to **right** (bottom or left in MyPack Options). Default size is **full** (right/left: full height between the top and bottom insets; a side panel width capped so the opposite edge keeps a gap). **75%** is an option. **Glass blur** is on by default: a translucent panel and a blurred scrim, so the page shows through the inset gaps.
- In a drawer, a reply count opens its replies in a new drawer on top; the ones below step back as a stack (each 5% smaller, lifted so a strip of its rounded edge shows, its content faded out) and come forward as you swipe the front one out; a breadcrumb shows the path.
- "Go to reply" closes the drawers and highlights the reply on the page. Photos open in a viewer over the drawers.
- Inside, the list follows X's own Replies section: the "Replies" bar sits on the same surface with no band or rules, and replies are split by spacing, not divider lines. Follows X's light, dim and dark themes. Cmd/Ctrl-click opens a post the normal way.

## What it asks for

`GM_getValue` / `GM_setValue` for Options (`placement`, `defaultSnap`, `glassBlur`), and `@resource mypack-options options.json`. It runs on x.com and twitter.com only.

## How it gets its data

It sends the page's own `TweetDetail` GraphQL request again, with another post's id: the page's headers (its request
signature included) and sign-in, no API key, nothing leaving X (x.com and its api.x.com). It never changes the page's
route; if X refuses the request, the drawer offers to open the post the normal way. The script keeps the last request it
saw (in x.com's local storage) for the next launch; until it has seen one, the first post you open opens X's way.

X changes its web app often: the 2026 redesign moved the API to `api.x.com`, reshaped its answers and dropped the
`data-testid` markup. The parser (`parseDetail`) reads both answer shapes and the page code both markups; expect to
update them from time to time. `x-thread-view.test.js` covers the parser and the drawer snap / dismiss helpers:

```sh
node --test extensions/x-thread-view/x-thread-view.test.js
```
