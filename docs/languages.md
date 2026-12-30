# Studio languages · 工作站语言

Open the project menu and choose **Language**, or press **⌘K / Ctrl+K** and type the language's own name. The first visit follows the browser's language preferences. A manual choice is saved in this browser when storage is available. A file opened from disk can have different preferences from a server tab.

点工程名，在 **语言** 菜单切换，或按 **⌘K / Ctrl+K** 搜索语言原名。初次使用时跟随浏览器语言。选择只保存在当前浏览器，切换不重载工程、不写入撤销历史。阿拉伯语和希伯来语使用从右到左的界面，时间线、音符网格、信号流和数值滑杆保持原来的操作方向。

| Menu | Language | Tag |
| --- | --- | --- |
| English | English | en |
| 简体中文 | Simplified Chinese | zh-Hans |
| 繁體中文 | Traditional Chinese | zh-Hant |
| 日本語 | Japanese | ja |
| 한국어 | Korean | ko |
| Français | French | fr |
| Deutsch | German | de |
| Español | Spanish | es |
| Português | Portuguese (Brazilian wording) | pt |
| Nederlands | Dutch | nl |
| Polski | Polish | pl |
| العربية | Arabic | ar |
| עברית | Hebrew | he |
| Bahasa Indonesia | Indonesian | id |
| 粵語 | Cantonese (traditional characters) | yue |
| Tiếng Việt | Vietnamese | vi |
| বাংলা | Bengali | bn |
| ไทย | Thai | th |
| हिन्दी | Hindi | hi |

## What changes

- Use English, a localized name or a type ID such as `fmSynth` in the patch library. The command palette supports the same module names when Patch is open.
- Built-in labels, instrument parameters and many tooltips are translated. Names you give projects or nodes, prompts and external agent replies keep their original text. MCP, CLI, JSON, script APIs and MIDI identifiers are unchanged. Some diagnostics, units, specialist labels and external device names remain in English.
- The interface ships inside the HTML. Choosing a language does not contact a translation service. The browser uses installed system fonts for scripts outside the bundled font's coverage.
- The 447 core strings and common audio terms have dedicated translations. Supplementary strings include machine-assisted drafts produced locally with [M2M100](https://huggingface.co/facebook/m2m100_418M) and Chinese script conversion. Simplified Chinese has an additional editing pass. Advanced terminology still needs native-language review. Cantonese uses Hong Kong wording for common actions and shares written technical descriptions with traditional Chinese.

## Contributing

Each file under [src/locales](../src/locales/) named for a language mirrors the groups in [en.json](../src/locales/en.json). Within each group, keep the same number and order of phrases separated by `|`. Keep placeholders such as `{label}` exactly once.

The supplemental [studio.json](../src/locales/studio.json) holds one phrase per line. Its columns follow the table above and the `languages` declaration in [i18n.ts](../src/i18n.ts). In a browser, only the chosen language is indexed. English labels are also search aliases. Keep each phrase's original case and punctuation. Reuse the existing key when adding a common control.

The [Vite transform](../scripts/localize.mjs) handles literal JSX text and selected display attributes. Call `translate` for computed display labels. Keep raw values on options and preserve user-provided content. Avoid translating data passed to actions. The [key inventory](../scripts/locale-keys.mjs) also covers module specifications and labels assembled dynamically.

Run `npm run test:locales` to check coverage, column counts, placeholders and transform behavior. Run `npm run build` then `node tests/languages.browser.mjs` to exercise the resulting standalone HTML, including language persistence, module searches and switching languages during playback with a pending draft.
