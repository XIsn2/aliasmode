# MlioNix API & MCP Keyword Index (v0.1.0-beta.75)

- **OpenAPI Paths**: 13
- **MCP Tools**: 41

## Local API Paths

| Methods | Path |
| --- | --- |
| `GET` | `/status` |
| `GET` | `/api/v1/status` |
| `GET` | `/api/v1/browser/start` |
| `GET` | `/api/v1/browser/stop` |
| `GET` | `/api/v1/browser/active` |
| `POST` | `/api/v2/browser-profile/delete-cache` |
| `GET` | `/api/v1/browser/cookies` |
| `GET` | `/api/v1/group/list` |
| `POST` | `/api/v1/group/create` |
| `GET` | `/api/v1/user/list` |
| `POST` | `/api/v1/user/create` |
| `POST` | `/api/v1/user/delete` |
| `POST` | `/api/v1/user/update` |

## MCP Tools

| Tool | Summary |
| --- | --- |
| `mlionix_profiles_list` | List MlioNix profiles, their proxy host:port (never credentials) and current browser state. Cloud profiles include expec |
| `mlionix_profiles_replace_proxies` | Dry-run or apply bulk proxy replacements to closed MlioNix Cloud profiles. Apply always preflights first. |
| `mlionix_profile_create` | Create a persistent MlioNix profile, or an explicit temporary profile. Without engine, Windows creates an MlioNix Chromi |
| `mlionix_profile_update` | Edit a closed MlioNix profile by ID. Cloud profiles need expectedVersion from mlionix_profiles_list. Only supplied field |
| `mlionix_profile_delete` | Move a closed MlioNix profile to Trash. Only the user can empty Trash. |
| `mlionix_browser_open` | Open an MlioNix browser and select it for Playwright actions. |
| `mlionix_browser_select` | Select an open MlioNix browser for subsequent Playwright actions. |
| `mlionix_browser_status` | Get the selected browser state, or the state of one profile. |
| `mlionix_browser_close` | Safely capture and close one MlioNix browser. |
| `browser_close` | Safely capture and close the selected MlioNix browser. |
| `browser_resize` | Resize the browser window |
| `browser_console_messages` | Returns all console messages |
| `browser_handle_dialog` | Handle a dialog |
| `browser_evaluate` | Evaluate JavaScript expression on page or element |
| `browser_file_upload` | Upload one or multiple files |
| `browser_fill_form` | Fill multiple form fields |
| `browser_press_key` | Press a key on the keyboard |
| `browser_type` | Type text into editable element |
| `browser_navigate` | Navigate to a URL |
| `browser_navigate_back` | Go back to the previous page |
| `browser_network_requests` | Returns all network requests since loading the page |
| `browser_mouse_move_xy` | Move mouse to a given position |
| `browser_mouse_click_xy` | Click left mouse button at a given position |
| `browser_mouse_drag_xy` | Drag left mouse button to a given position |
| `browser_pdf_save` | Save page as PDF |
| `browser_run_code` | Run Playwright code snippet |
| `browser_take_screenshot` | Take a screenshot of the current page. You can't perform actions based on the screenshot, use browser_snapshot for actio |
| `browser_snapshot` | Capture accessibility snapshot of the current page, this is better than screenshot |
| `browser_click` | Perform click on a web page |
| `browser_drag` | Perform drag and drop between two elements |
| `browser_hover` | Hover over element on page |
| `browser_select_option` | Select an option in a dropdown |
| `browser_generate_locator` | Generate locator for the given element to use in tests |
| `browser_tabs` | List, create, close, or select a browser tab. |
| `browser_start_tracing` | Start trace recording |
| `browser_stop_tracing` | Stop trace recording |
| `browser_wait_for` | Wait for text to appear or disappear or a specified time to pass |
| `browser_verify_element_visible` | Verify element is visible on the page |
| `browser_verify_text_visible` | Verify text is visible on the page. Prefer browser_verify_element_visible if possible. |
| `browser_verify_list_visible` | Verify list is visible on the page |
| `browser_verify_value` | Verify element value |
