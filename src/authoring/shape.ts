/** Sample normalized time in [0, 1]; endpoints and result share the same units. */
export type Shape = (u: number, from: number, to: number) => number;

export type ShapeParams = null | boolean | number | string | readonly ShapeParams[] |
    { readonly [key: string]: ShapeParams };

/** Build a pure shape from serializable parameters, throwing for invalid parameters. */
export type ShapeDefinition = (params: ShapeParams) => Shape;
export type ShapeDefinitions = Readonly<Record<string, ShapeDefinition>>;
