# X Thread View

Opens a post and its nested replies in a bottom drawer over the page, in X's own look and icons, without leaving where you are: X's route, the page and your scroll stay.

- A post's reply count (or a click on the post) opens its replies. Writing a reply moves to a reply control after the post's time.
- Each drawer has a long pill swipe handle at the top, rounded top corners (24px), a hairline edge and a soft shadow; the page behind is dimmed softly and blurred. On X's dark and dim themes the drawer uses X's raised surface colour so it stands out from the page. Drag down to dismiss that level (release past a threshold). The drawer snaps between about half the screen and nearly full (100dvh minus 6rem).
- In a drawer, a reply count opens its replies in a new drawer on top; the ones below step back as a stack (each 5% smaller, lifted so a 22px strip of its rounded top shows, its content faded out) and come forward as you swipe the front one down; a breadcrumb shows the path. Back (or Esc) closes one level at a time.
- Drawers rise from the bottom of the screen. A post starts loading while the pointer rests on it.
- "Go to reply" closes the drawers and highlights the reply on the page. Photos open in a viewer over the drawers.
- Follows X's light, dim and dark themes. Cmd/Ctrl-click opens a post the normal way.

## What it asks for

`@grant none`: no MyPack or GM functions. It runs on x.com and twitter.com only.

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
