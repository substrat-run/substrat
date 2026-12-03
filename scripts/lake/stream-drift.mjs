/** All lake streams use JSON and authenticate direct ingestion as well as enabling Worker bindings. */
export function declareLakeStream(name, schema) {
  return {
    name,
    format: { type: 'json' },
    http: { enabled: true, authentication: true },
    worker_binding: { enabled: true },
    schema,
  };
}

/** Compare the properties the provisioner declares. The API may echo unrelated metadata. */
export function streamDrift(declared, live) {
  const lines = [];
  const same = (label, want, got) => {
    if (want !== got) lines.push(`${label}: declared ${JSON.stringify(want)}, live ${JSON.stringify(got)}`);
  };
  same('format.type', declared.format.type, live.format?.type);
  same('http.enabled', declared.http.enabled, Boolean(live.http?.enabled));
  same('http.authentication', declared.http.authentication, Boolean(live.http?.authentication));
  same('worker_binding.enabled', declared.worker_binding.enabled, Boolean(live.worker_binding?.enabled));
  const fieldLine = (field) => `${field.name}: ${field.type}${field.unit ? `(${field.unit})` : ''}${field.required ? ' required' : ''}`;
  const want = new Map(declared.schema.fields.map((field) => [field.name, fieldLine(field)]));
  const got = new Map((live.schema?.fields ?? []).map((field) => [field.name, fieldLine(field)]));
  for (const [name, line] of want) {
    if (!got.has(name)) lines.push(`schema: declared field missing live — ${line}`);
    else if (got.get(name) !== line) lines.push(`schema: declared ${line}; live ${got.get(name)}`);
  }
  for (const [name, line] of got) if (!want.has(name)) lines.push(`schema: live field not declared — ${line}`);
  return lines;
}
