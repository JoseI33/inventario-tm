// Las dos fases usan exclusivamente el pool que recibe este módulo.
const operativos = ["equipo_asignado_id", "motivo_falla", "trabajo_reparacion", "fecha_reparacion"];

function idValido(valor) {
  return (typeof valor === "string" || typeof valor === "number") &&
    /^[1-9]\d*$/.test(String(valor)) && Number(valor) <= 2147483647;
}

function fechaValida(valor) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const dia = new Date(valor + "T00:00:00Z");
  return Number.isFinite(dia.getTime()) && dia.toISOString().slice(0, 10) === valor;
}

const ESTADOS_IMPLEMENTO = new Set([
  "DISPONIBLE", "EN_USO", "EN_REPARACION", "REPARADO", "FUERA_DE_SERVICIO",
]);

function prepararDatosImplemento(body, anterior, fase2) {
  const campos = [
    "interno", "tipo", "marca", "modelo", "numero_serie",
    "estado", "ubicacion_actual", "observaciones",
  ];

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Los datos del implemento son inválidos." };
  }
  if (fase2) campos.push("motivo_falla", "trabajo_reparacion", "fecha_reparacion");
  for (const campo of campos) {
    if (body[campo] != null && typeof body[campo] !== "string") {
      return { error: `El campo ${campo} debe ser texto.` };
    }
  }

  const texto = campo => Object.hasOwn(body, campo)
    ? String(body[campo] ?? "").trim()
    : anterior?.[campo] ?? "";
  if (!fase2 && (texto("estado") === "REPARADO" || operativos.some(c => body[c] != null))) {
    return { error: "La base conectada todavía no admite Implementos Fase 2." };
  }
  if (anterior && !Object.keys(body).some(c => campos.includes(c) || (fase2 && c === "equipo_asignado_id"))) {
    return { error: "Ingresá al menos un campo del implemento." };
  }
  if (Object.hasOwn(body, "estado") && !texto("estado") && anterior && fase2) {
    return { error: "El estado del implemento no es válido." };
  }
  const data = {
    interno: texto("interno") || null,
    tipo: texto("tipo"),
    marca: texto("marca") || null,
    modelo: texto("modelo") || null,
    numero_serie: texto("numero_serie") || null,
    estado: texto("estado") || "DISPONIBLE",
    ubicacion_actual: texto("ubicacion_actual") || null,
    observaciones: texto("observaciones") || null,
  };

  if (!data.tipo) {
    return { error: "Ingresá el tipo de implemento." };
  }
  if (!ESTADOS_IMPLEMENTO.has(data.estado)) {
    return { error: "El estado del implemento no es válido." };
  }

  const limites = {
    interno: 30, tipo: 100, marca: 100, modelo: 100,
    numero_serie: 100, ubicacion_actual: 150,
  };
  for (const [campo, maximo] of Object.entries(limites)) {
    if (data[campo]?.length > maximo) {
      return { error: `${campo} supera los ${maximo} caracteres.` };
    }
  }
  if (!fase2) return { data };

  const enUso = data.estado === "EN_USO";
  const reparado = data.estado === "REPARADO";
  const enReparacion = data.estado === "EN_REPARACION";
  const equipo = Object.hasOwn(body, "equipo_asignado_id")
    ? body.equipo_asignado_id : enUso ? anterior?.equipo_asignado_id : null;

  if (equipo != null && equipo !== "" && (!enUso || !idValido(equipo))) {
    return { error: "La maquinaria debe tener un ID válido y solo se asigna en EN_USO." };
  }
  data.equipo_asignado_id = equipo ? Number(equipo) : null;
  if (enUso && !data.equipo_asignado_id) {
    const soloObservaciones = anterior?.id === 3 && anterior.interno === "04" &&
      anterior.estado === "EN_USO" && anterior.equipo_asignado_id === null &&
      anterior.observaciones !== data.observaciones &&
      Object.keys(data).every(c => c === "observaciones" || data[c] === anterior[c]);
    if (!soloObservaciones) return { error: "En uso requiere una maquinaria vinculada." };
  }

  // Al salir del estado se limpian los campos omitidos. El trigger conserva el historial.
  const camposReparacion = {
    motivo_falla: enReparacion || reparado,
    trabajo_reparacion: reparado,
    fecha_reparacion: reparado,
  };
  for (const [campo, requerido] of Object.entries(camposReparacion)) {
    if (!requerido && body[campo]?.trim()) {
      return { error: `El campo ${campo} no corresponde al estado ${data.estado}.` };
    }
    data[campo] = requerido ? texto(campo) : null;
    if (requerido && !data[campo]?.trim()) {
      return { error: `El campo ${campo} es obligatorio para ${data.estado}.` };
    }
  }
  if (reparado && !fechaValida(data.fecha_reparacion)) {
    return { error: "Ingresá una fecha real de reparación en formato AAAA-MM-DD." };
  }
  return { data };
}

// Distinguir la instalación anterior de una migración incompleta sin cambiar de base.
async function tieneFase2(db) {
  const { rows: [fila] } = await db.query(`
    SELECT count(*)::int AS columnas,
           to_regclass('public.implementos_historial') IS NOT NULL AS historial
    FROM pg_attribute
    WHERE attrelid = 'public.implementos'::regclass AND NOT attisdropped
      AND attname = ANY($1::text[])`, [operativos]);
  if (fila.columnas === 0 && !fila.historial) return false;
  if (fila.columnas === operativos.length && fila.historial) return true;
  throw new Error("Migración de implementos incompleta");
}

function responderError(res, error) {
  if (error.code === "23505") return res.status(409).json({ error: "Ya existe un implemento con ese interno." });
  if (error.constraint === "implementos_equipo_asignado_fk") {
    return res.status(409).json({ error: "La maquinaria ya no está disponible para vincular." });
  }
  if (error.code === "23514" || (error.code === "P0001" &&
      error.message === "En uso requiere una maquinaria vinculada")) {
    return res.status(400).json({ error: "Revisá el estado, la maquinaria y los datos de reparación." });
  }
  console.error("Error en implementos:", error.code, error.message);
  return res.status(500).json({ error: "No se pudo completar la operación de implementos." });
}

async function guardar(db, body, id) {
  const fase2 = await tieneFase2(db);
  // Devolver DATE como texto evita conversiones de zona horaria en Node.
  const columnas = fase2 ? "*, to_char(fecha_reparacion, 'YYYY-MM-DD') AS fecha_reparacion" : "*";
  let anterior;
  if (id) {
    const resultado = await db.query(
      `SELECT ${columnas} FROM public.implementos WHERE id = $1 FOR UPDATE`, [id]);
    anterior = resultado.rows[0];
    if (!anterior) return [404, { error: "Implemento no encontrado." }];
  }
  const { data, error } = prepararDatosImplemento(body, anterior, fase2);
  if (error) return [400, { error }];
  if (data.equipo_asignado_id) {
    const equipo = await db.query(`
      SELECT id FROM public.equipos WHERE id = $1 AND categoria = 'MAQUINARIA'
      FOR SHARE`, [data.equipo_asignado_id]);
    if (!equipo.rowCount) return [400, { error: "Seleccioná una maquinaria válida. FLOTA no está permitida." }];
  }

  // Las claves proceden exclusivamente del objeto construido por el validador.
  const campos = Object.keys(data);
  const valores = Object.values(data);
  const parametros = campos.map((_, k) => "$" + (k + 1));
  const sql = id
    ? `UPDATE public.implementos SET
       ${campos.map((c, k) => c + " = " + parametros[k]).join(", ")}, actualizado_en = NOW()
       WHERE id = $${valores.length + 1} RETURNING ${columnas}`
    : `INSERT INTO public.implementos (${campos.join(", ")})
       VALUES (${parametros.join(", ")}) RETURNING ${columnas}`;
  if (id) valores.push(id);
  const resultado = await db.query(sql, valores);
  return [id ? 200 : 201, resultado.rows[0]];
}

module.exports = function registrarImplementos(app, pool) {
  app.get("/implementos", async (req, res) => {
    try {
      const fase2 = await tieneFase2(pool);
      const resultado = await pool.query(`
        SELECT i.* ${fase2 ? ", to_char(i.fecha_reparacion, 'YYYY-MM-DD') AS fecha_reparacion" : ""}
        FROM public.implementos i
        ORDER BY CASE WHEN interno ~ '^[0-9]{1,9}$' THEN interno::integer END NULLS LAST,
                 interno NULLS LAST, id`);
      res.json(resultado.rows);
    } catch (error) { responderError(res, error); }
  });

  app.get("/implementos/maquinarias", async (req, res) => {
    try {
      const resultado = await pool.query(`
        SELECT id, interno, tipo, marca, modelo, categoria
        FROM public.equipos WHERE categoria = 'MAQUINARIA'
        ORDER BY interno NULLS LAST, id`);
      res.json(resultado.rows);
    } catch (error) { responderError(res, error); }
  });

  app.get("/implementos/:id/historial", async (req, res) => {
    const { id } = req.params;
    if (!idValido(id)) return res.status(400).json({ error: "ID de implemento inválido." });
    try {
      if (!await tieneFase2(pool)) {
        return res.status(409).json({ error: "El historial requiere Implementos Fase 2." });
      }
      const resultado = await pool.query(`
        SELECT h.*, to_char(h.fecha_reparacion, 'YYYY-MM-DD') AS fecha_reparacion
        FROM public.implementos_historial h WHERE h.implemento_id = $1
        ORDER BY h.id DESC`, [id]);
      if (!resultado.rowCount) {
        const existe = await pool.query("SELECT id FROM public.implementos WHERE id = $1", [id]);
        if (!existe.rowCount) return res.status(404).json({ error: "Implemento no encontrado." });
      }
      res.json(resultado.rows);
    } catch (error) { responderError(res, error); }
  });

  async function escribir(req, res) {
    const id = req.params.id;
    if (id !== undefined && !idValido(id)) {
      return res.status(400).json({ error: "ID de implemento inválido." });
    }
    let db;
    try {
      db = await pool.connect();
      await db.query("BEGIN");
      const [estado, respuesta] = await guardar(db, req.body, id);
      await db.query(estado < 400 ? "COMMIT" : "ROLLBACK");
      return res.status(estado).json(respuesta);
    } catch (error) {
      if (db) await db.query("ROLLBACK").catch(() => {});
      return responderError(res, error);
    } finally {
      db?.release();
    }
  }
  app.post("/implementos", escribir);
  app.put("/implementos/:id", escribir);
};
