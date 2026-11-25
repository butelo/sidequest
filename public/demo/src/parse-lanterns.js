/**
 * Parse the observatory's CSV readings into typed-ish records.
 * Kept deliberately small: the archive values readable evidence over
 * clever code.
 */
export function parseLanterns(text) {
  const [header, ...lines] = text.trim().split(/\r?\n/)
  const columns = header.split(",").map((name) => name.trim())
  return lines
    .filter((line) => line.trim())
    .map((line) => {
      const values = line.split(",")
      const record = {}
      for (const [index, column] of columns.entries()) {
        record[column] = values[index]?.trim() ?? ""
      }
      return {
        ...record,
        hour: record.hour,
        people: Number(record.people) || 0,
        light: record.light || "unknown",
      }
    })
}

export function groupByLight(readings) {
  return readings.reduce((groups, reading) => {
    groups[reading.light] ??= []
    groups[reading.light].push(reading)
    return groups
  }, {})
}

export function usefulDark(readings) {
  return readings.filter(
    (reading) => reading.light === "dark" || /useful/i.test(reading.note ?? ""),
  )
}
