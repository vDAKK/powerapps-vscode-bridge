# Browser store listing — Power Apps X VS Code

Text to paste into the Chrome Web Store, Edge Add-ons and Firefox AMO forms.

## Name

Power Apps X VS Code

## Short description (max 132 characters)

Edit Power Apps formulas and Power Automate flows in VS Code, live from your browser. Unofficial, not affiliated with Microsoft.

## Detailed description

Edit Power Apps canvas app formulas and Power Automate flows in Visual Studio Code.

Power Apps: the formula bar of Power Apps Studio and VS Code stay in sync, live and in both directions:
• Select a control in Studio and its formula opens in VS Code.
• Type in VS Code and the formula is written into Studio, keeping Studio's undo history.
• Studio formula errors appear in the VS Code Problems panel.
• Browse the app tree and control properties from the VS Code sidebar.

Power Automate: open a flow in the designer and work on it from VS Code:
• The flow opens as a JSON file and a tree of its actions, with connector logos.
• Changes are checked (connector parameters, SharePoint columns, expressions), shown as a diff and saved to Power Automate only after you confirm.
• Test a single connector action and see the result in a table.
• Run inspector: run history, inputs and outputs of each action, variable values, resubmit or cancel a run.

Requires the "Power Apps X VS Code" extension for VS Code (Visual Studio Marketplace or Open VSX).

Privacy: no data collection, no analytics. The extension talks to VS Code on 127.0.0.1 (localhost) only. For Power Automate it calls Microsoft's own services with the session already open in the page; your sign-in tokens stay in the page and are never sent to VS Code or anywhere else.

Unofficial project, not affiliated with or endorsed by Microsoft. Power Apps and Visual Studio Code are trademarks of Microsoft.

## Category

Developer Tools

## Single purpose (Chrome)

Let developers edit Power Apps formulas and Power Automate flows, open in the browser, from the Visual Studio Code editor running on the same computer.

## Permission justifications (Chrome / Edge)

- **Host permission `https://*.powerapps.com/*`**: the extension reads the selected control, property and formula from the Power Apps Studio page and writes formulas edited in VS Code back into its formula bar. Flows can also be opened from Power Apps (solutions), so the Power Automate script runs there too.
- **Host permissions `https://make.powerautomate.com/*`, `https://*.powerautomate.com/*`**: on the Power Automate designer, the extension reads the open flow and, when the user asks from VS Code, saves it, tests one action or reads its run history. These calls go to Microsoft's Power Automate, Power Platform and Dataverse APIs with the session the page already uses; sign-in tokens are never sent outside the page.
- The extension runs only on Power Apps and Power Automate pages.
- **scripting**: the popup's "Page diagnostic" button runs a read-only script on the current Power Apps tab to report which page elements were detected, to help troubleshoot.
- **activeTab**: gives the diagnostic access to the current tab only when the user clicks the button.
- **storage**: stores one setting, the local port number used to reach VS Code.
- **Remote code**: none. All code is in the package. The extension's own connection is a WebSocket to 127.0.0.1; the Power Automate calls are made by the page to Microsoft's services.

## Data usage (Chrome privacy form)

- Data collected: none of the listed categories. Nothing is sent to the developer or to third parties: flow data and formulas go only to VS Code on the same computer (127.0.0.1). The page's Microsoft sign-in token is used inside the page to call Microsoft's APIs and is never transmitted elsewhere.
- Certify: not sold to third parties, not used for unrelated purposes, not used for creditworthiness.

## Privacy policy URL

https://github.com/vDAKK/powerapps-vscode-bridge/blob/main/PRIVACY.md

## Assets to provide

| Asset | Size | Status |
|---|---|---|
| Store icon | 128×128 | `browser-extension/icons/icon-128.png` |
| Screenshots (1 to 5) | 1280×800 or 640×400 | `store/images/screenshot-*.png` (none for Power Automate yet) |
| Small promo tile (Chrome) | 440×280 | Optional |

## Notes for reviewers (version 0.8.0)

- New: Power Automate support (`flow.js`, injected on Power Automate and Power Apps pages).
- New host permissions: `https://make.powerautomate.com/*` and `https://*.powerautomate.com/*`.
- `flow.js` runs in the page (MAIN world) to see the flow open in the designer and the access tokens of the page's own requests to Microsoft (api.flow.microsoft.com, *.api.powerplatform.com, the environment's *.dynamics.com). It uses them only to call these Microsoft APIs from the page, at the user's request from VS Code. Tokens never leave the page.
- Running a flow, testing an action that is not a read, resubmitting or cancelling a run each need a confirmation from the user in VS Code. Saving a flow shows the changes and asks for confirmation by default (setting `powerappsBridge.flowConfirmSave`).
- No minified or generated code: the package is the source.
