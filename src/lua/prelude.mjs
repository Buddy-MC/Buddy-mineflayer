// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).

/**
 * Lua-side scaffolding: a JSON decoder (so body results become real Lua
 * tables — wasmoon hands back userdata otherwise), a display-aware print,
 * the __buddy wrapper that every buddy.* function goes through, and an
 * instruction cap for programs that never call the body.
 */
export const PRELUDE = String.raw`
-- Lua 5.2 shims: the mod's engine is 5.2, wasmoon is 5.4.
unpack = unpack or table.unpack
loadstring = loadstring or load

local function __json_decode(s)
  local i, n = 1, #s
  local function fail(msg) error("bad JSON from the body at byte " .. i .. ": " .. msg, 0) end
  local function skip()
    while i <= n do
      local c = string.sub(s, i, i)
      if c == " " or c == "\t" or c == "\n" or c == "\r" then i = i + 1 else break end
    end
  end
  local parse_value
  local function parse_string()
    i = i + 1
    local out = {}
    while i <= n do
      local c = string.sub(s, i, i)
      if c == '"' then i = i + 1 return table.concat(out) end
      if c == "\\" then
        local e = string.sub(s, i + 1, i + 1)
        if e == '"' or e == "\\" or e == "/" then out[#out + 1] = e; i = i + 2
        elseif e == "b" then out[#out + 1] = "\b"; i = i + 2
        elseif e == "f" then out[#out + 1] = "\f"; i = i + 2
        elseif e == "n" then out[#out + 1] = "\n"; i = i + 2
        elseif e == "r" then out[#out + 1] = "\r"; i = i + 2
        elseif e == "t" then out[#out + 1] = "\t"; i = i + 2
        elseif e == "u" then
          local cp = tonumber(string.sub(s, i + 2, i + 5), 16)
          if not cp then fail("bad \\u escape") end
          i = i + 6
          if cp >= 0xD800 and cp <= 0xDBFF then
            local cp2 = tonumber(string.sub(s, i + 2, i + 5), 16)
            if cp2 and cp2 >= 0xDC00 and cp2 <= 0xDFFF then
              cp = 0x10000 + ((cp - 0xD800) * 0x400) + (cp2 - 0xDC00)
              i = i + 6
            end
          end
          out[#out + 1] = utf8.char(cp)
        else fail("bad escape") end
      else
        local j = i
        while j <= n do
          local d = string.sub(s, j, j)
          if d == '"' or d == "\\" then break end
          j = j + 1
        end
        out[#out + 1] = string.sub(s, i, j - 1)
        i = j
      end
    end
    fail("unterminated string")
  end
  local function parse_number()
    local j = i
    if string.sub(s, j, j) == "-" then j = j + 1 end
    while j <= n and string.match(string.sub(s, j, j), "%d") do j = j + 1 end
    if string.sub(s, j, j) == "." then
      j = j + 1
      while j <= n and string.match(string.sub(s, j, j), "%d") do j = j + 1 end
    end
    local e = string.sub(s, j, j)
    if e == "e" or e == "E" then
      j = j + 1
      local sign = string.sub(s, j, j)
      if sign == "+" or sign == "-" then j = j + 1 end
      while j <= n and string.match(string.sub(s, j, j), "%d") do j = j + 1 end
    end
    local text = string.sub(s, i, j - 1)
    local num = tonumber(text)
    if num == nil then fail("bad number") end
    i = j
    return num
  end
  parse_value = function()
    skip()
    local c = string.sub(s, i, i)
    if c == "{" then
      i = i + 1
      local out = {}
      skip()
      if string.sub(s, i, i) == "}" then i = i + 1 return out end
      while true do
        skip()
        if string.sub(s, i, i) ~= '"' then fail("object key") end
        local key = parse_string()
        skip()
        if string.sub(s, i, i) ~= ":" then fail("colon") end
        i = i + 1
        out[key] = parse_value()
        skip()
        local d = string.sub(s, i, i)
        if d == "," then i = i + 1
        elseif d == "}" then i = i + 1 return out
        else fail("object") end
      end
    elseif c == "[" then
      i = i + 1
      local out = {}
      local index = 1
      skip()
      if string.sub(s, i, i) == "]" then i = i + 1 return out end
      while true do
        out[index] = parse_value()
        index = index + 1
        skip()
        local d = string.sub(s, i, i)
        if d == "," then i = i + 1
        elseif d == "]" then i = i + 1 return out
        else fail("array") end
      end
    elseif c == '"' then
      return parse_string()
    elseif string.sub(s, i, i + 3) == "true" then
      i = i + 4 return true
    elseif string.sub(s, i, i + 4) == "false" then
      i = i + 5 return false
    elseif string.sub(s, i, i + 3) == "null" then
      i = i + 4 return nil
    else
      return parse_number()
    end
  end
  local value = parse_value()
  skip()
  if i <= n then fail("trailing bytes") end
  return value
end

local function __display(value, depth, seen)
  local t = type(value)
  if t == "string" then return value end
  if t ~= "table" then return tostring(value) end
  if depth > 4 then return "{...}" end
  seen = seen or {}
  if seen[value] then return "<cycle>" end
  seen[value] = true
  local parts = {}
  local length = #value
  local shown = math.min(length, 12)
  for i = 1, shown do parts[#parts + 1] = __display(value[i], depth + 1, seen) end
  if length > shown then parts[#parts + 1] = "... (" .. length .. " items)" end
  local keys = {}
  for k in pairs(value) do
    if not (type(k) == "number" and k >= 1 and k <= length and k == math.floor(k)) then keys[#keys + 1] = k end
  end
  table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
  local keyShown = math.min(#keys, 12)
  for i = 1, keyShown do
    local k = keys[i]
    parts[#parts + 1] = tostring(k) .. " = " .. __display(value[k], depth + 1, seen)
  end
  if #keys > keyShown then parts[#parts + 1] = "... (" .. #keys .. " keys)" end
  seen[value] = nil
  return "{" .. table.concat(parts, ", ") .. "}"
end

print = function(...)
  local n = select("#", ...)
  local parts = {}
  for i = 1, n do parts[#parts + 1] = __display(select(i, ...), 1) end
  __print_text(table.concat(parts, "\t"))
end

function __buddy(path, ...)
  local line = 0
  if debug and debug.getinfo then
    local info = debug.getinfo(2, "l")
    if info then line = info.currentline or 0 end
  end
  local r = __json_decode(__buddy_call(path, ...))
  if not r.ok then
    local message = r.error or "call failed"
    __stderr(line, path, message)
    if r.hint and r.hint ~= "" then message = message .. " — " .. r.hint end
    error(message, 0)
  end
  if r.notes then
    for i = 1, #r.notes do __stderr(line, path, r.notes[i]) end
  end
  return r.value
end

if debug and debug.sethook then
  local ticks = 0
  debug.sethook(function()
    ticks = ticks + 1
    if ticks > 2000 then error("instruction limit exceeded", 0) end
  end, "", 100000)
end
`;

export function buildApiSource(paths) {
  const lines = ['buddy = {}'];
  const groups = new Set(paths.map((p) => p.split('.').slice(0, 2).join('.')));
  for (const group of groups) lines.push(`${group} = {}`);
  for (const path of paths) {
    lines.push(`${path} = function(...) return __buddy("${path}", ...) end`);
  }
  return lines.join('\n');
}
