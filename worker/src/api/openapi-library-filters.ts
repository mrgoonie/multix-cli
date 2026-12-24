/** The filters of the media library in the OpenAPI document, for file lists and smart collections. */

import {
  ASSET_SOURCES,
  COLORS,
  KNOWLEDGE,
  MAX_RATING,
  MEDIA_KINDS,
  REVIEW_STATES,
} from "../library/library-types.js";
import type { Json } from "./openapi-helpers.js";
import { filterText, param } from "./openapi-library-parts.js";

export const FILTER_PARAMS: Json[] = [
  param(
    "q",
    { type: "string", maxLength: 200 },
    "Words that all appear in the file name, tags, description, provider, model, command or project; case and accents are ignored",
  ),
  param("kind", { type: "string", enum: [...MEDIA_KINDS] }, "File family"),
  param("source", { type: "string", enum: [...ASSET_SOURCES] }, "How the file got here"),
  param("provider", filterText, "Exact provider name"),
  param("model", filterText, "Exact model name"),
  param("project", filterText, "Id or name of a project; `none`: in no project"),
  param("favorite", { type: "boolean" }, "Only favorites, or only the others"),
  param(
    "min_rating",
    { type: "integer", minimum: 1, maximum: MAX_RATING },
    "This rating or higher; files without a rating never match",
  ),
  param("color", { type: "string", enum: [...COLORS] }, "Color label"),
  param(
    "review",
    { type: "string", enum: [...REVIEW_STATES, "none"] },
    "Review state; `none` finds files nobody reviewed",
  ),
  param("tags", { type: "string" }, "Tags separated by commas; files with all of them"),
  param("folder_id", filterText, "Files directly in this folder; `none`: in no folder"),
  param("collection_id", filterText, "Files of this collection"),
  param(
    "cost",
    { type: "string", enum: [...KNOWLEDGE] },
    "Whether the cost of the run that made the file is known",
  ),
  param(
    "min_cost_usd",
    { type: "number", minimum: 0 },
    "Known cost of the run, at least; an unknown cost never matches",
  ),
  param(
    "max_cost_usd",
    { type: "number", minimum: 0 },
    "Known cost of the run, at most; an unknown cost never matches",
  ),
  param(
    "used",
    { type: "string", enum: [...KNOWLEDGE] },
    "`known`: opened or downloaded through multix. `unknown`: no use is known, which does not prove that the file is unused",
  ),
  param("from", { type: "string" }, "Created on or after this UTC date or time"),
  param("to", { type: "string" }, "Created on or before this UTC date, or before this time"),
  param("job_id", filterText, "Files of one job"),
];
