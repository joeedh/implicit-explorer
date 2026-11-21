import type { DataStruct } from "../pathux_core.js";

/**
 * DataStruct.struct() takes no description and returns the child struct, so tooltips
 * for struct members are set here on the member DataPath it just added.
 */
export function structMember<DS extends DataStruct>(
  parent: DataStruct,
  path: string,
  apiname: string,
  uiname: string,
  child: DS,
  description: string,
): DS {
  parent.struct(path, apiname, uiname, child);
  parent.pathmap[apiname].description(description);
  return child;
}
