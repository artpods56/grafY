"use client";

import * as React from "react";

const Editor = React.lazy(() =>
  import("./SchemaFieldEditor").then(({ SchemaFieldEditor }) => ({
    default: SchemaFieldEditor,
  })),
);

/** Reading an Answer format needs only its summary. Load editing controls on demand. */
export function SchemaFieldEditor(props: React.ComponentProps<typeof Editor>) {
  return (
    <React.Suspense fallback={<span role="status">Loading fields…</span>}>
      <Editor {...props} />
    </React.Suspense>
  );
}
