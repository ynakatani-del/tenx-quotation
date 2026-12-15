# React + Vite

> 社内アプリ共通方針: [10X Internal Application Platform Guide](https://github.com/ynakatani-del/tenx-portal/blob/main/docs/internal-app-platform-guide.md)

## Operations

- [Gmail notification relay operations and handover](docs/gmail-notification-relay-operations.md)
- [Quotation approval mail transition plan (review only)](docs/quotation-approval-mail-transition.md)
- [Onboarding email notification operations](docs/onboarding-email-notification.md)
- [In-app guide and protected handover maintenance](docs/quotation-guide-maintenance.md)

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
