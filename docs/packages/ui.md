# packages/ui

The shared React components of anvil, published inside the repository as `@anvil/ui`.

- Holds every component that screens use, built with shadcn/ui on BiXKU tokens
- Also holds the global styles and the brand files
- Screens take components from here, not their own Radix or shadcn copies
- Loads no data: apps pass it what to show
- Apps import it, and it never imports an app
