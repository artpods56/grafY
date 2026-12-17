export type SchemaStarter = { id: string; label: string; schemaText: string };

export const SCHEMA_STARTERS: readonly SchemaStarter[] = [
  {
    id: "named-entities",
    label: "Named entities",
    schemaText: JSON.stringify({
      title: "Named entities",
      type: "object",
      properties: {
        entities: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: {
                type: "string",
                description: "As written in the source.",
              },
              kind: {
                type: "string",
                enum: ["person", "place", "organization", "other"],
              },
              quote: {
                type: "string",
                description: "The passage that names it.",
              },
            },
            required: ["name", "kind"],
            additionalProperties: false,
          },
        },
      },
      required: ["entities"],
      additionalProperties: false,
    }),
  },
  {
    id: "document-with-lists",
    label: "Document with lists",
    schemaText: JSON.stringify({
      title: "Document with lists",
      type: "object",
      properties: {
        document: {
          type: "object",
          properties: {
            title: { type: "string" },
            date: { type: "string" },
            author: { type: "string" },
          },
          additionalProperties: false,
        },
        people: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              role: { type: "string" },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
        events: {
          type: "array",
          items: {
            type: "object",
            properties: {
              description: { type: "string" },
              date: { type: "string" },
              place: { type: "string" },
            },
            required: ["description"],
            additionalProperties: false,
          },
        },
      },
      required: ["document", "people", "events"],
      additionalProperties: false,
    }),
  },
];
