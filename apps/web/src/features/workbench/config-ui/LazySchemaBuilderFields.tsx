"use client";

import * as React from "react";

const Fields = React.lazy(() =>
  import("./SchemaBuilderFields").then(({ SchemaBuilderFields }) => ({
    default: SchemaBuilderFields,
  })),
);

export function SchemaBuilderFields(
  props: React.ComponentProps<typeof Fields>,
) {
  return (
    <React.Suspense fallback={<span role="status">Loading fields…</span>}>
      <Fields {...props} />
    </React.Suspense>
  );
}
