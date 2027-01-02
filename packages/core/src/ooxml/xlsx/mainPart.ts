/** The kinds of Excel file: workbooks and templates, each with macros, and add-ins. */

/** The content type of the main part of each kind of file, by its extension. */
export const MAIN_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
  xltx: "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml",
  xltm: "application/vnd.ms-excel.template.macroEnabled.main+xml",
  xlam: "application/vnd.ms-excel.addin.macroEnabled.main+xml",
} as const;
