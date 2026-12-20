// Lookups into the generated backend spec types (`generated/v1.ts`, `generated/v2.ts`), used by the checks.
import type { components as ComponentsV1, paths as PathsV1 } from "./generated/v1.js";
import type { components as ComponentsV2, paths as PathsV2 } from "./generated/v2.js";

type Method = "get" | "post";

type RouteOf<Paths> = {
  [Path in keyof Paths & string]: {
    [M in Method]: M extends keyof Paths[Path]
      ? Paths[Path][M] extends undefined
        ? never
        : `${M} ${Path}`
      : never;
  }[Method];
}[keyof Paths & string];

type ResponseOf<Paths, Path extends keyof Paths, M extends Method> = M extends keyof Paths[Path]
  ? NonNullable<Paths[Path][M]> extends {
      responses: { 200: { content: { "application/json": infer Body } } };
    }
    ? Body
    : never
  : never;

export type SpecSchemas = ComponentsV1["schemas"];
export type SpecRoute = RouteOf<PathsV1>;
export type SpecResponse<Path extends keyof PathsV1, M extends Method> = ResponseOf<
  PathsV1,
  Path,
  M
>;

export type SpecSchemasV2 = ComponentsV2["schemas"];
export type SpecRouteV2 = RouteOf<PathsV2>;
export type SpecResponseV2<Path extends keyof PathsV2, M extends Method> = ResponseOf<
  PathsV2,
  Path,
  M
>;
