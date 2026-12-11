# Invenio mockup v2

Uses the official shadcn/ui components, with a DCIM-specific page based on the dashboard-01 layout. No custom CSS design system.

## Run locally

From the repository root, with Node.js and npm installed:

```bash
npx create-next-app@latest invenio-preview --ts --tailwind --eslint --app --src-dir --import-alias '@/*' --use-npm --yes
cd invenio-preview
npx shadcn@latest init -d
npx shadcn@latest add dashboard-01 login-01 progress sheet select table badge input separator chart sidebar card button --yes
cp ../mockups/shadcn-dcim/v2/page.tsx src/app/page.tsx
npm run dev
```

Open http://localhost:3000. The official registry supplies the UI component source and LoginForm. This setup has not been built or browser-tested in the assistant environment.

All records are synthetic. Google login is a simulation. Rack power is the sum of server readings, not actual PDU power.

Official references:
- https://ui.shadcn.com/blocks
- https://ui.shadcn.com/docs/components/sidebar
- https://ui.shadcn.com/docs/components/chart
- https://ui.shadcn.com/docs/components/table

The existing GitHub Pages HTML preview is v1 and is not replaced by this React source until a successful build/deployment.
