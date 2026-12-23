/* eslint-disable @typescript-eslint/no-require-imports */
const path = require("path");

const dev = process.env.NODE_ENV !== "production";

// next/babel always rewrites `{...props}` into a helper call, whatever the
// browser targets say. Every supported browser spreads objects natively, and
// the helper took over a quarter of the script time while zooming the canvas.
function nextBabelWithNativeSpread(api, options) {
  const preset = require("next/babel").default(api, options);
  const spreadPlugin = require("next/dist/compiled/babel/plugin-proposal-object-rest-spread");
  const plugins = preset.plugins.filter(
    (entry) => (Array.isArray(entry) ? entry[0] : entry) !== spreadPlugin,
  );
  if (plugins.length === preset.plugins.length) {
    throw new Error(
      "next/babel no longer adds its object spread plugin: use the plain preset in babel.config.js",
    );
  }
  return { ...preset, plugins };
}

module.exports = {
  presets: [nextBabelWithNativeSpread],
  plugins: [
    [
      "@stylexjs/babel-plugin",
      {
        dev,
        runtimeInjection: false,
        enableInlinedConditionalMerge: true,
        treeshakeCompensation: true,
        aliases: {
          "@/*": [path.join(__dirname, "src", "*")],
        },
        // NOTE: keep the default `themeFileExtension` (`.stylex`). The plugin
        // matches import specifiers ending in `.stylex` (e.g. `./tokens.stylex`)
        // and then resolves the concrete `.stylex.ts`/`.stylex.js` file itself.
        unstable_moduleResolution: { type: "commonJS" },
      },
    ],
  ],
};
