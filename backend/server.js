const path = require("path");

require("dotenv").config({
  path: path.join(__dirname, ".env"),
});

const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const pool = require("./db");

const { autenticar } = require("./auth");

const app = express();

app.use(cors());
app.use(express.json());

app.get("/", (req, res) => {
  res.send("API TM ROLDAN funcionando");
});


app.post("/auth/login", async (req, res) => {
  try {
    const email =
      typeof req.body?.email === "string"
        ? req.body.email.trim().toLowerCase()
        : "";

    const password =
      typeof req.body?.password === "string"
        ? req.body.password
        : "";

    if (!email || !password) {
      return res.status(400).json({
        error: "Ingresá correo y contraseña.",
      });
    }

    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
      console.error("JWT_SECRET no está configurado correctamente.");

      return res.status(500).json({
        error: "Error de configuración del servidor.",
      });
    }

    app.get("/auth/me", autenticar, (req, res) => {
  res.json({
    usuario: req.usuario,
    permisos: req.permisos,
  });
});

    // Buscar el usuario y su rol
    const resultado = await pool.query(
      `
      SELECT
        u.id,
        u.nombre,
        u.email,
        u.password_hash,
        u.activo,
        u.empresa_id,
        r.id AS rol_id,
        r.codigo AS rol,
        e.activo AS empresa_activa
      FROM usuarios_sistema u
      JOIN roles r ON r.id = u.rol_id
      LEFT JOIN empresas_sistema e ON e.id = u.empresa_id
      WHERE LOWER(u.email) = $1
      LIMIT 1
      `,
      [email]
    );

    const usuario = resultado.rows[0];

    // Verificar contraseña
    const claveValida = usuario
      ? await bcrypt.compare(password, usuario.password_hash)
      : false;

    if (
      !usuario ||
      !claveValida ||
      usuario.activo !== true ||
      (usuario.empresa_id !== null && usuario.empresa_activa !== true)
    ) {
      return res.status(401).json({
        error: "Credenciales incorrectas o cuenta no disponible.",
      });
    }

    // Consultar los permisos del rol
    const resultadoPermisos = await pool.query(
      `
      SELECT p.codigo
      FROM rol_permisos rp
      JOIN permisos p ON p.id = rp.permiso_id
      WHERE rp.rol_id = $1
      ORDER BY p.codigo
      `,
      [usuario.rol_id]
    );

    const permisos = resultadoPermisos.rows.map(
      (permiso) => permiso.codigo
    );

    // Generar token de acceso
    const token = jwt.sign(
      {
        rol: usuario.rol,
        empresaId: usuario.empresa_id,
      },
      process.env.JWT_SECRET,
      {
        subject: String(usuario.id),
        algorithm: "HS256",
        issuer: "tmroldan-api",
        expiresIn: "8h",
      }
    );

    res.json({
      mensaje: "Inicio de sesión correcto.",
      token,
      usuario: {
        id: usuario.id,
        nombre: usuario.nombre,
        email: usuario.email,
        rol: usuario.rol,
        empresa_id: usuario.empresa_id,
      },
      permisos,
    });

  } catch (error) {
    console.error("Error en inicio de sesión:", error);

    res.status(500).json({
      error: "Error al iniciar sesión.",
    });
  }
});


app.get("/equipos", async (req, res) => {
  try {
    const resultado = await pool.query(
      "SELECT * FROM equipos ORDER BY interno"
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Error al consultar equipos",
    });
  }
});

app.get("/services", async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT
        s.id,
        e.interno,
        s.fecha,
        s.horometro,
        s.tipo,
        s.observaciones
      FROM services s
      JOIN equipos e ON e.id = s.equipo_id
      ORDER BY s.fecha DESC, s.horometro DESC
    `);

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Error al consultar services",
    });
  }
});

app.put("/equipos/:interno/horometro", async (req, res) => {
  const { interno } = req.params;
  const { horometro, fecha } = req.body;

  const client = await pool.connect();

  try {
    if (!horometro || !fecha) {
      return res.status(400).json({
        error: "Horómetro y fecha son obligatorios",
      });
    }

    const nuevoHorometro = Number(horometro);

    if (Number.isNaN(nuevoHorometro) || nuevoHorometro < 0) {
      return res.status(400).json({
        error: "El horómetro ingresado no es válido",
      });
    }

    await client.query("BEGIN");

    // Buscar equipo
    const equipoActual = await client.query(
      `
      SELECT id, horometro_actual
      FROM equipos
      WHERE interno = $1
      FOR UPDATE
      `,
      [interno]
    );

    if (equipoActual.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        error: "Equipo no encontrado",
      });
    }

    const equipo = equipoActual.rows[0];

    // Buscar el último horómetro REAL registrado
    const ultimoRegistro = await client.query(
      `
      SELECT horometro, fecha
      FROM horometros
      WHERE equipo_id = $1
      ORDER BY fecha DESC, id DESC
      LIMIT 1
      `,
      [equipo.id]
    );

    if (ultimoRegistro.rows.length > 0) {
      const ultimoHorometro = Number(
        ultimoRegistro.rows[0].horometro
      );

      if (nuevoHorometro < ultimoHorometro) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error:
            `El nuevo horómetro no puede ser menor al último registrado (${ultimoHorometro} hs)`,
        });
      }
    }

    // Guardar historial
    await client.query(
      `
      INSERT INTO horometros (
        equipo_id,
        fecha,
        horometro
      )
      VALUES ($1, $2, $3)
      `,
      [equipo.id, fecha, nuevoHorometro]
    );

    // Actualizar horómetro actual del equipo
    const resultado = await client.query(
      `
      UPDATE equipos
      SET horometro_actual = $1
      WHERE id = $2
      RETURNING *
      `,
      [nuevoHorometro, equipo.id]
    );

    await client.query("COMMIT");

    res.json(resultado.rows[0]);

  } catch (error) {
    await client.query("ROLLBACK");

    console.error(
      "Error al actualizar horómetro:",
      error
    );

    res.status(500).json({
      error: "Error al actualizar horómetro",
    });

  } finally {
    client.release();
  }
});


/* =========================================
   ACTUALIZAR HORÓMETRO POR ID DE EQUIPO
========================================= */

app.put("/equipos/id/:equipoId/horometro", async (req, res) => {
  const equipoId = Number(req.params.equipoId);
  const { horometro, fecha } = req.body;

  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  if (
    horometro === "" ||
    horometro === null ||
    horometro === undefined ||
    !fecha
  ) {
    return res.status(400).json({
      error: "Horómetro y fecha son obligatorios.",
    });
  }

  const nuevoHorometro = Number(horometro);

  if (
    !Number.isSafeInteger(nuevoHorometro) ||
    nuevoHorometro < 0
  ) {
    return res.status(400).json({
      error: "El horómetro ingresado no es válido.",
    });
  }

  let client;

  try {
    client = await pool.connect();

    await client.query("BEGIN");

    // Buscar por ID único, no por interno
    const equipoActual = await client.query(
      `
      SELECT id, interno, horometro_actual
      FROM equipos
      WHERE id = $1
      FOR UPDATE
      `,
      [equipoId],
    );

    if (equipoActual.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

        // Buscar el último horómetro registrado
    const ultimoRegistro = await client.query(
      `
      SELECT horometro, fecha
      FROM horometros
      WHERE equipo_id = $1
      ORDER BY fecha DESC, id DESC
      LIMIT 1
      `,
      [equipoId],
    );

    if (ultimoRegistro.rows.length > 0) {
      const ultimoHorometro = Number(
        ultimoRegistro.rows[0].horometro,
      );

      if (nuevoHorometro < ultimoHorometro) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error:
            `El nuevo horómetro no puede ser menor al último registrado (${ultimoHorometro} hs).`,
        });
      }
    }

    // Guardar el historial del equipo correcto
    await client.query(
      `
      INSERT INTO horometros (
        equipo_id,
        fecha,
        horometro
      )
      VALUES ($1, $2, $3)
      `,
      [equipoId, fecha, nuevoHorometro],
    );

    // Actualizar el horómetro del equipo
    const resultado = await client.query(
      `
      UPDATE equipos
      SET horometro_actual = $1
      WHERE id = $2
      RETURNING *
      `,
      [nuevoHorometro, equipoId],
    );

    await client.query("COMMIT");

    res.json({
      mensaje: "Horómetro actualizado correctamente.",
      equipo: resultado.rows[0],
    });
  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(console.error);
    }

    console.error("Error al actualizar horómetro:", error);

    res.status(500).json({
      error: "Error al actualizar horómetro.",
    });
  } finally {
    if (client) client.release();
  }
});


app.put("/equipos/:interno/plan-mantenimiento", async (req, res) => {
  const { interno } = req.params;
  const { plan_id } = req.body;

  try {
    const resultado = await pool.query(
      `
      UPDATE equipos
      SET plan_mantenimiento_id = $1
      WHERE interno = $2
      RETURNING *
      `,
      [plan_id, interno]
    );

    if (resultado.rows.length === 0) {
      return res.status(404).json({
        error: "Equipo no encontrado",
      });
    }
   
    res.json(resultado.rows[0]);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al asignar plan de mantenimiento",
    });
  }
});


/* =========================================
   ACTUALIZAR PLAN DE MANTENIMIENTO POR ID
========================================= */

app.put("/equipos/id/:equipoId/plan-mantenimiento", async (req, res) => {
  const equipoId = Number(req.params.equipoId);
  const { plan_id } = req.body;

  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  if (plan_id === undefined) {
    return res.status(400).json({
      error: "Debés indicar el plan de mantenimiento.",
    });
  }

  try {
    const resultado = await pool.query(
      `
      UPDATE equipos
      SET plan_mantenimiento_id = $1
      WHERE id = $2
      RETURNING *
      `,
      [plan_id, equipoId]
    );

    if (resultado.rows.length === 0) {
      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

    res.json(resultado.rows[0]);

  } catch (error) {
    console.error(
      "Error al actualizar plan de mantenimiento:",
      error
    );

    res.status(500).json({
      error: "Error al actualizar plan de mantenimiento.",
    });
  }
});


// MARCAR PENDIENTE COMO EN PROCESO
app.put("/pendientes/:id/en-proceso", async (req, res) => {
  const { id } = req.params;

  try {
    const resultado = await pool.query(
      `
      UPDATE pendientes
      SET estado = 'EN PROCESO'
      WHERE id = $1
        AND estado <> 'FINALIZADO'
      RETURNING *
      `,
      [id]
    );

    if (resultado.rows.length === 0) {
      return res.status(404).json({
        error: "Pendiente no encontrado o ya finalizado",
      });
    }

    res.json({
      mensaje: "Pendiente marcado como en proceso",
      pendiente: resultado.rows[0],
    });
  } catch (error) {
    console.error("Error actualizando pendiente:", error);

    res.status(500).json({
      error: "Error al actualizar pendiente",
    });
  }
});

// FINALIZAR PENDIENTE
app.put("/pendientes/:id/finalizar", async (req, res) => {
  const { id } = req.params;
  const { solucion } = req.body;

  try {
    if (!solucion?.trim()) {
      return res.status(400).json({
        error: "Ingresá la solución realizada",
      });
    }

    const resultado = await pool.query(
      `
      UPDATE pendientes
      SET
        estado = 'FINALIZADO',
        fecha_finalizacion = CURRENT_DATE,
        solucion = $1
      WHERE id = $2
        AND estado <> 'FINALIZADO'
      RETURNING *
      `,
      [solucion.trim(), id]
    );

    if (resultado.rows.length === 0) {
      return res.status(404).json({
        error: "Pendiente no encontrado o ya finalizado",
      });
    }

    res.json({
      mensaje: "Pendiente finalizado correctamente",
      pendiente: resultado.rows[0],
    });
  } catch (error) {
    console.error("Error finalizando pendiente:", error);

    res.status(500).json({
      error: "Error al finalizar pendiente",
    });
  }
});

app.post("/equipos/:interno/mantenimientos", async (req, res) => {
  const { interno } = req.params;

  const {
    componente_id,
    fecha,
    horometro,
    observaciones,
  } = req.body;

  try {
    if (!componente_id || !fecha || !horometro) {
      return res.status(400).json({
        error: "Componente, fecha y horómetro son obligatorios",
      });
    }

    const equipo = await pool.query(
      `
      SELECT id
      FROM equipos
      WHERE interno = $1
      `,
      [interno]
    );

    if (equipo.rows.length === 0) {
      return res.status(404).json({
        error: "Equipo no encontrado",
      });
    }

    const resultado = await pool.query(
      `
      INSERT INTO mantenimientos (
        equipo_id,
        componente_id,
        fecha,
        horometro,
        observaciones
      )
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
      `,
      [
        equipo.rows[0].id,
        componente_id,
        fecha,
        Number(horometro),
        observaciones || null,
      ]
    );

    res.status(201).json(resultado.rows[0]);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al registrar mantenimiento",
    });
  }
});

app.post("/equipos/:interno/services", async (req, res) => {
  const { interno } = req.params;
  const { fecha, horometro } = req.body;

  try {
    if (!fecha || !horometro) {
      return res.status(400).json({
        error: "Fecha y horómetro son obligatorios",
      });
    }

    const equipo = await pool.query(
      "SELECT id FROM equipos WHERE interno = $1",
      [interno]
    );

    if (equipo.rows.length === 0) {
      return res.status(404).json({
        error: "Equipo no encontrado",
      });
    }

    const resultado = await pool.query(
      `
      INSERT INTO services (
        equipo_id,
        fecha,
        horometro,
        tipo,
        observaciones
      )
      VALUES ($1, $2, $3, 'Motor', $4)
      RETURNING *
      `,
      [
        equipo.rows[0].id,
        fecha,
        Number(horometro),
        "Carga desde configuración",
      ]
    );

    res.status(201).json(resultado.rows[0]);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al registrar service de motor",
    });
  }
});

app.get("/equipos/:interno/horometros", async (req, res) => {
  const { interno } = req.params;

  try {
    const resultado = await pool.query(
      `
      SELECT
        h.id,
        h.fecha,
        h.horometro
      FROM horometros h
      JOIN equipos e ON e.id = h.equipo_id
      WHERE e.interno = $1
      ORDER BY h.fecha DESC, h.id DESC
      `,
      [interno]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar historial de horómetros",
    });
  }
});

app.get("/equipos-activos", async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT
        e.interno,
        e.tipo,
        e.marca,
        e.modelo,
        c.empresa,
        c.ubicacion,
        c.fecha_inicio,
        c.horometro_inicio,

        h.fecha AS ultima_visita,
        h.horometro AS horometro_ultima_visita,
        h.fecha_anterior,
        h.horometro_anterior,

        (h.horometro - c.horometro_inicio) AS diferencia_horas,

        s.fecha AS fecha_ultimo_service_motor,
        s.horometro AS horometro_ultimo_service_motor,

        CASE
          WHEN s.horometro IS NULL THEN NULL
          ELSE s.horometro + 300
        END AS proximo_service_motor,

        CASE
          WHEN s.horometro IS NULL OR h.horometro IS NULL THEN NULL
          ELSE (s.horometro + 300) - h.horometro
        END AS horas_restantes_service_motor,

        CASE
          WHEN h.fecha IS NULL THEN NULL
          ELSE CURRENT_DATE - h.fecha::date
        END AS dias_sin_control,

        CASE
          WHEN
            h.horometro_anterior IS NULL
            OR h.fecha_anterior IS NULL
            OR h.fecha IS NULL
            OR h.fecha::date = h.fecha_anterior::date
          THEN NULL
          ELSE
            ROUND(
              (h.horometro - h.horometro_anterior)::numeric
              /
              NULLIF(
                h.fecha::date - h.fecha_anterior::date,
                0
              ),
              2
            )
        END AS promedio_horas_dia,

        CASE
          WHEN
            h.horometro IS NULL
            OR h.horometro_anterior IS NULL
            OR h.fecha IS NULL
            OR h.fecha_anterior IS NULL
            OR h.fecha::date = h.fecha_anterior::date
          THEN NULL
          ELSE
            ROUND(
              h.horometro::numeric
              +
              (
                (h.horometro - h.horometro_anterior)::numeric
                /
                NULLIF(
                  h.fecha::date - h.fecha_anterior::date,
                  0
                )
              )
              *
              (CURRENT_DATE - h.fecha::date),
              0
            )
        END AS horometro_estimado,

        CASE
          WHEN
            s.horometro IS NULL
            OR h.horometro IS NULL
            OR h.horometro_anterior IS NULL
            OR h.fecha IS NULL
            OR h.fecha_anterior IS NULL
            OR h.fecha::date = h.fecha_anterior::date
          THEN NULL
          ELSE
            ROUND(
              (s.horometro + 300)::numeric
              -
              (
                h.horometro::numeric
                +
                (
                  (h.horometro - h.horometro_anterior)::numeric
                  /
                  NULLIF(
                    h.fecha::date - h.fecha_anterior::date,
                    0
                  )
                )
                *
                (CURRENT_DATE - h.fecha::date)
              ),
              0
            )
        END AS horas_restantes_estimadas

      FROM contratos_equipos c

      JOIN equipos e
        ON e.id = c.equipo_id

      LEFT JOIN LATERAL (
        SELECT
          MAX(CASE WHEN orden = 1 THEN fecha END) AS fecha,
          MAX(CASE WHEN orden = 1 THEN horometro END) AS horometro,
          MAX(CASE WHEN orden = 2 THEN fecha END) AS fecha_anterior,
          MAX(CASE WHEN orden = 2 THEN horometro END) AS horometro_anterior
        FROM (
          SELECT
            h2.fecha,
            h2.horometro,
            ROW_NUMBER() OVER (
              ORDER BY h2.fecha DESC, h2.id DESC
            ) AS orden
          FROM horometros h2
          WHERE h2.equipo_id = e.id
          ORDER BY h2.fecha DESC, h2.id DESC
          LIMIT 2
        ) ultimos
      ) h ON true

      LEFT JOIN LATERAL (
        SELECT
          s2.fecha,
          s2.horometro
        FROM services s2
        WHERE s2.equipo_id = e.id
          AND LOWER(s2.tipo) = 'motor'
        ORDER BY s2.horometro DESC, s2.id DESC
        LIMIT 1
      ) s ON true

      WHERE c.activo = true

      ORDER BY CAST(e.interno AS INTEGER) ASC;
    `);

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar equipos activos",
    });
  }
});

app.post("/equipos", async (req, res) => {
  const {
    categoria = "MAQUINARIA",

    // Datos generales
    tipo,
    marca,
    modelo,

    // Maquinaria
    interno,
    horometro_actual,
    frecuencia_service,

    // Flota
    patente,
    anio,
    responsable,
    kilometraje_actual,
  } = req.body;

  try {
    // =========================
    // VALIDACIÓN GENERAL
    // =========================

    if (!tipo || !marca) {
      return res.status(400).json({
        error: "Completá los campos obligatorios.",
      });
    }

    // =========================
    // MAQUINARIA
    // =========================

    if (categoria === "MAQUINARIA") {
      if (
        !interno ||
        horometro_actual === "" ||
        horometro_actual === null ||
        horometro_actual === undefined
      ) {
        return res.status(400).json({
          error: "Completá interno y horómetro actual.",
        });
      }

      const existe = await pool.query(
        "SELECT id FROM equipos WHERE interno = $1",
        [interno]
      );

      if (existe.rows.length > 0) {
        return res.status(400).json({
          error: `El interno ${interno} ya existe.`,
        });
      }

      const resultado = await pool.query(
        `
        INSERT INTO equipos (
          categoria,
          interno,
          tipo,
          marca,
          modelo,
          horometro_actual,
          frecuencia_service
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *
        `,
        [
          "MAQUINARIA",
          interno,
          tipo,
          marca,
          modelo || null,
          Number(horometro_actual),
          Number(frecuencia_service) || 300,
        ]
      );

      return res.status(201).json(resultado.rows[0]);
    }

    // =========================
    // FLOTA
    // =========================

    if (categoria === "FLOTA") {
      if (
        !patente ||
        kilometraje_actual === "" ||
        kilometraje_actual === null ||
        kilometraje_actual === undefined
      ) {
        return res.status(400).json({
          error: "Completá patente y kilometraje actual.",
        });
      }

      const patenteNormalizada = patente
        .trim()
        .toUpperCase();

      const existe = await pool.query(
        `
        SELECT id
        FROM equipos
        WHERE UPPER(patente) = $1
        `,
        [patenteNormalizada]
      );

      if (existe.rows.length > 0) {
        return res.status(400).json({
          error: `La patente ${patenteNormalizada} ya existe.`,
        });
      }

      const resultado = await pool.query(
        `
        INSERT INTO equipos (
          categoria,
          interno,
          patente,
          tipo,
          marca,
          modelo,
          anio,
          responsable,
          kilometraje_actual,
          horometro_actual,
          frecuencia_service
        )
        VALUES (
          $1, NULL, $2, $3, $4, $5,
          $6, $7, $8, NULL, NULL
        )
        RETURNING *
        `,
        [
          "FLOTA",
          patenteNormalizada,
          tipo,
          marca,
          modelo || null,
          anio ? Number(anio) : null,
          responsable || null,
          Number(kilometraje_actual),
        ]
      );

      return res.status(201).json(resultado.rows[0]);
    }

    // Categoría desconocida
    return res.status(400).json({
      error: "Categoría de equipo no válida.",
    });

  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al crear el equipo.",
    });
  }
});

app.post("/flota/:id/lecturas", async (req, res) => {
  const { id } = req.params;
  const { fecha, kilometraje, observaciones } = req.body;

  const client = await pool.connect();

  try {
    if (
      kilometraje === "" ||
      kilometraje === null ||
      kilometraje === undefined
    ) {
      return res.status(400).json({
        error: "Ingresá el kilometraje.",
      });
    }

    const nuevoKilometraje = Number(kilometraje);

    if (
      !Number.isInteger(nuevoKilometraje) ||
      nuevoKilometraje < 0
    ) {
      return res.status(400).json({
        error: "El kilometraje ingresado no es válido.",
      });
    }

    await client.query("BEGIN");

    // Buscamos y bloqueamos el vehículo mientras actualizamos
    const equipoResultado = await client.query(
      `
      SELECT
        id,
        patente,
        categoria,
        kilometraje_actual
      FROM equipos
      WHERE id = $1
      FOR UPDATE
      `,
      [id]
    );

    if (equipoResultado.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        error: "Vehículo no encontrado.",
      });
    }

    const vehiculo = equipoResultado.rows[0];

    if (vehiculo.categoria !== "FLOTA") {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error: "El equipo seleccionado no pertenece a Flota.",
      });
    }

    // Buscamos la última lectura registrada
    const ultimaLecturaResultado = await client.query(
      `
      SELECT kilometraje
      FROM flota_lecturas
      WHERE equipo_id = $1
      ORDER BY fecha DESC, id DESC
      LIMIT 1
      `,
      [id]
    );

    const ultimaLectura =
      ultimaLecturaResultado.rows.length > 0
        ? Number(ultimaLecturaResultado.rows[0].kilometraje)
        : Number(vehiculo.kilometraje_actual || 0);

    // Evitamos que el kilometraje retroceda
    if (nuevoKilometraje < ultimaLectura) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error: `El kilometraje no puede ser menor a ${ultimaLectura.toLocaleString(
          "es-AR"
        )} km.`,
      });
    }

    // Guardamos la lectura
    const lecturaResultado = await client.query(
      `
      INSERT INTO flota_lecturas (
        equipo_id,
        fecha,
        kilometraje,
        observaciones
      )
      VALUES ($1, COALESCE($2::date, CURRENT_DATE), $3, $4)
      RETURNING *
      `,
      [
        id,
        fecha || null,
        nuevoKilometraje,
        observaciones || null,
      ]
    );

    // Actualizamos el kilometraje rápido del vehículo
    await client.query(
      `
      UPDATE equipos
      SET kilometraje_actual = $1
      WHERE id = $2
      `,
      [nuevoKilometraje, id]
    );

    await client.query("COMMIT");

    return res.status(201).json({
      mensaje: "Kilometraje registrado correctamente.",
      patente: vehiculo.patente,
      lectura: lecturaResultado.rows[0],
      kilometraje_actual: nuevoKilometraje,
    });
  } catch (error) {
    await client.query("ROLLBACK");

    console.error(error);

    // Dos lecturas para el mismo vehículo el mismo día
    if (error.code === "23505") {
      return res.status(400).json({
        error:
          "Ya existe una lectura para este vehículo en esa fecha.",
      });
    }

    return res.status(500).json({
      error: "Error al registrar el kilometraje.",
    });
  } finally {
    client.release();
  }
});

app.post("/flota/:id/mantenimientos", async (req, res) => {
  const { id } = req.params;

  const {
    tipo,
    fecha,
    kilometraje,
    frecuencia_km,
    codigo_repuesto,
    observaciones,
  } = req.body;

  try {
    if (
      !tipo ||
      !fecha ||
      kilometraje === "" ||
      kilometraje === null ||
      kilometraje === undefined
    ) {
      return res.status(400).json({
        error: "Completá tipo, fecha y kilometraje.",
      });
    }

    const kilometrajeNumero = Number(kilometraje);
    const frecuenciaNumero = Number(frecuencia_km);

    if (
      !Number.isInteger(kilometrajeNumero) ||
      kilometrajeNumero < 0
    ) {
      return res.status(400).json({
        error: "El kilometraje no es válido.",
      });
    }

    if (
      !Number.isInteger(frecuenciaNumero) ||
      frecuenciaNumero <= 0
    ) {
      return res.status(400).json({
        error: "La frecuencia de mantenimiento no es válida.",
      });
    }

    const equipo = await pool.query(
      `
      SELECT id, categoria, patente
      FROM equipos
      WHERE id = $1
      `,
      [id],
    );

    if (equipo.rows.length === 0) {
      return res.status(404).json({
        error: "Vehículo no encontrado.",
      });
    }

    if (equipo.rows[0].categoria !== "FLOTA") {
      return res.status(400).json({
        error: "El equipo seleccionado no pertenece a Flota.",
      });
    }

    const resultado = await pool.query(
      `
      INSERT INTO flota_mantenimientos (
  equipo_id,
  tipo,
  fecha,
  kilometraje,
  frecuencia_km,
  codigo_repuesto,
  observaciones
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
      `,
      [
        id,
  tipo,
  fecha,
  kilometrajeNumero,
  frecuenciaNumero,
  codigo_repuesto?.trim() || null,
  observaciones?.trim() || null,
      ],
    );

    res.status(201).json(resultado.rows[0]);
  } catch (error) {
    console.error(
      "Error al registrar mantenimiento de flota:",
      error,
    );

    res.status(500).json({
      error: "Error al registrar el mantenimiento.",
    });
  }
});

app.put("/flota/mantenimientos/:id", async (req, res) => {
  const { id } = req.params;

  const {
  fecha,
  kilometraje,
  frecuencia_km,
  codigo_repuesto,
  observaciones,
} = req.body;

  try {
    if (
      !fecha ||
      kilometraje === "" ||
      kilometraje === null ||
      kilometraje === undefined
    ) {
      return res.status(400).json({
        error: "Completá fecha y kilometraje.",
      });
    }

    const kilometrajeNumero = Number(kilometraje);
    const frecuenciaNumero = Number(frecuencia_km);

    if (
      !Number.isInteger(kilometrajeNumero) ||
      kilometrajeNumero < 0
    ) {
      return res.status(400).json({
        error: "El kilometraje no es válido.",
      });
    }

    if (
      !Number.isInteger(frecuenciaNumero) ||
      frecuenciaNumero <= 0
    ) {
      return res.status(400).json({
        error: "La frecuencia no es válida.",
      });
    }

    const resultado = await pool.query(
      `
      UPDATE flota_mantenimientos
      SET
        fecha = $1,
        kilometraje = $2,
        frecuencia_km = $3,
        codigo_repuesto = $4,
        observaciones = $5
      WHERE id = $6
      RETURNING *
      `,
      [
        fecha,
    kilometrajeNumero,
    frecuenciaNumero,
    codigo_repuesto?.trim() || null,
    observaciones?.trim() || null,
    id,
      ],
    );

    if (resultado.rows.length === 0) {
      return res.status(404).json({
        error: "Mantenimiento no encontrado.",
      });
    }

    res.json(resultado.rows[0]);
  } catch (error) {
    console.error(
      "Error al modificar mantenimiento de flota:",
      error,
    );

    res.status(500).json({
      error: "Error al modificar el mantenimiento.",
    });
  }
});

app.post("/contratos", async (req, res) => {
  const {
    interno,
    empresa,
    ubicacion,
    fecha_inicio,
    horometro_inicio,
    tipo_contrato,
  } = req.body;

  try {
    if (!interno || !empresa || !fecha_inicio || !horometro_inicio || !tipo_contrato) {
      return res.status(400).json({
        error: "Completá los campos obligatorios del contrato.",
      });
    }

    const equipo = await pool.query(
      "SELECT id FROM equipos WHERE interno = $1",
      [interno]
    );

    if (equipo.rows.length === 0) {
      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

    const resultado = await pool.query(
      `
      INSERT INTO contratos_equipos (
        equipo_id,
        empresa,
        ubicacion,
        fecha_inicio,
        horometro_inicio,
        tipo_contrato,
        activo
      )
      VALUES ($1, $2, $3, $4, $5, $6, true)
      RETURNING *
      `,
      [
        equipo.rows[0].id,
        empresa,
        ubicacion || null,
        fecha_inicio,
        Number(horometro_inicio),
        tipo_contrato || null,
      ]
    );

    res.status(201).json(resultado.rows[0]);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al crear el contrato.",
    });
  }
});

app.get("/equipos/:interno/plan-mantenimiento", async (req, res) => {
  const { interno } = req.params;

  try {
    const resultado = await pool.query(
      `
      SELECT
        e.interno,

        p.id AS plan_id,
        p.nombre AS plan,

        c.id AS componente_id,
        c.nombre AS componente,
        c.codigo,

        pc.frecuencia_horas,
        pc.cantidad,
        pc.unidad,
        pc.opcional

      FROM equipos e

      JOIN planes_mantenimiento p
        ON p.id = e.plan_mantenimiento_id

      JOIN plan_componentes pc
        ON pc.plan_id = p.id

      JOIN componentes_mantenimiento c
        ON c.id = pc.componente_id

      WHERE e.interno = $1

      ORDER BY
        pc.frecuencia_horas,
        c.nombre
      `,
      [interno]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar el plan de mantenimiento",
    });
  }
});


/* =========================================
   CONSULTAR PLAN DE MANTENIMIENTO POR ID
========================================= */

app.get("/equipos/id/:equipoId/plan-mantenimiento", async (req, res) => {
  const equipoId = Number(req.params.equipoId);

  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  try {
    const resultado = await pool.query(
      `
      SELECT
        e.id AS equipo_id,
        e.interno,

        p.id AS plan_id,
        p.nombre AS plan,

        c.id AS componente_id,
        c.nombre AS componente,
        c.codigo,

        pc.frecuencia_horas,
        pc.cantidad,
        pc.unidad,
        pc.opcional

      FROM equipos e

      JOIN planes_mantenimiento p
        ON p.id = e.plan_mantenimiento_id

      JOIN plan_componentes pc
        ON pc.plan_id = p.id

      JOIN componentes_mantenimiento c
        ON c.id = pc.componente_id

      WHERE e.id = $1

      ORDER BY
        pc.frecuencia_horas,
        c.nombre
      `,
      [equipoId]
    );

    res.json(resultado.rows);

  } catch (error) {
    console.error(
      "Error al consultar plan de mantenimiento:",
      error
    );

    res.status(500).json({
      error: "Error al consultar el plan de mantenimiento.",
    });
  }
});


app.get("/equipos/:interno/mantenimientos", async (req, res) => {
  const { interno } = req.params;

  try {
    const resultado = await pool.query(
      `
      SELECT
        e.interno,
        e.horometro_actual,

        p.id AS plan_id,
        p.nombre AS plan,

        c.id AS componente_id,
        c.nombre AS componente,
        c.codigo,

        COALESCE(
          ex.frecuencia_horas,
          pc.frecuencia_horas
        ) AS frecuencia_horas,

        pc.cantidad,
        pc.unidad,

        COALESCE(
          ex.opcional,
          pc.opcional
        ) AS opcional,

        m.fecha AS fecha_ultimo_mantenimiento,
        m.horometro AS horometro_ultimo_mantenimiento,

        (
          e.horometro_actual - m.horometro
        ) AS horas_usadas,

        (
          m.horometro +
          COALESCE(
            ex.frecuencia_horas,
            pc.frecuencia_horas
          )
        ) AS proximo_mantenimiento,

        (
          (
            m.horometro +
            COALESCE(
              ex.frecuencia_horas,
              pc.frecuencia_horas
            )
          ) - e.horometro_actual
        ) AS horas_restantes

      FROM equipos e

      JOIN planes_mantenimiento p
        ON p.id = e.plan_mantenimiento_id

      /*
        COMPONENTES DEL PLAN BASE
        + COMPONENTES AGREGADOS POR EXCEPCIÓN
      */
      JOIN LATERAL (
        SELECT
          pc1.componente_id,
          pc1.frecuencia_horas,
          pc1.cantidad,
          pc1.unidad,
          pc1.opcional

        FROM plan_componentes pc1

        WHERE pc1.plan_id = p.id

          AND NOT EXISTS (
            SELECT 1
            FROM equipo_componentes_excepciones ex1
            WHERE ex1.equipo_id = e.id
              AND ex1.componente_id = pc1.componente_id
              AND ex1.accion = 'EXCLUIR'
          )

        UNION ALL

        SELECT
          ex2.componente_id,
          ex2.frecuencia_horas,
          NULL AS cantidad,
          NULL AS unidad,
          ex2.opcional

        FROM equipo_componentes_excepciones ex2

        WHERE ex2.equipo_id = e.id
          AND ex2.accion = 'AGREGAR'
      ) pc ON true

      JOIN componentes_mantenimiento c
        ON c.id = pc.componente_id

      LEFT JOIN equipo_componentes_excepciones ex
        ON ex.equipo_id = e.id
        AND ex.componente_id = c.id
        AND ex.accion = 'AGREGAR'

      LEFT JOIN LATERAL (
        SELECT
          m2.fecha,
          m2.horometro

        FROM mantenimientos m2

        WHERE m2.equipo_id = e.id
          AND m2.componente_id = c.id

        ORDER BY
          m2.fecha DESC,
          m2.id DESC

        LIMIT 1
      ) m ON true

      WHERE e.interno = $1

        AND COALESCE(
          ex.opcional,
          pc.opcional
        ) = FALSE

        AND COALESCE(
          ex.frecuencia_horas,
          pc.frecuencia_horas
        ) > 300

      ORDER BY
        COALESCE(
          ex.frecuencia_horas,
          pc.frecuencia_horas
        ),
        c.nombre
      `,
      [interno]
    );

    const mantenimientos = resultado.rows.map((item) => {
      let estado = "Sin historial";

      if (item.horometro_ultimo_mantenimiento !== null) {
        if (item.horas_restantes <= 0) {
          estado = "Vencido";
        } else if (item.horas_restantes <= 200) {
          estado = "Próximo";
        } else {
          estado = "OK";
        }
      }

      return {
        ...item,
        estado,
      };
    });

    res.json(mantenimientos);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar mantenimientos",
    });
  }
});

app.get("/equipos/id/:equipoId/mantenimientos", async (req, res) => {
  const equipoId = Number(req.params.equipoId);

  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  try {
    const resultado = await pool.query(
      `
      SELECT
  e.id AS equipo_id,
  e.interno,
  e.horometro_actual,

        p.id AS plan_id,
        p.nombre AS plan,

        c.id AS componente_id,
        c.nombre AS componente,
        c.codigo,

        COALESCE(
          ex.frecuencia_horas,
          pc.frecuencia_horas
        ) AS frecuencia_horas,

        pc.cantidad,
        pc.unidad,

        COALESCE(
          ex.opcional,
          pc.opcional
        ) AS opcional,

        m.fecha AS fecha_ultimo_mantenimiento,
        m.horometro AS horometro_ultimo_mantenimiento,

        (
          e.horometro_actual - m.horometro
        ) AS horas_usadas,

        (
          m.horometro +
          COALESCE(
            ex.frecuencia_horas,
            pc.frecuencia_horas
          )
        ) AS proximo_mantenimiento,

        (
          (
            m.horometro +
            COALESCE(
              ex.frecuencia_horas,
              pc.frecuencia_horas
            )
          ) - e.horometro_actual
        ) AS horas_restantes

      FROM equipos e

      JOIN planes_mantenimiento p
        ON p.id = e.plan_mantenimiento_id

      /*
        COMPONENTES DEL PLAN BASE
        + COMPONENTES AGREGADOS POR EXCEPCIÓN
      */
      JOIN LATERAL (
        SELECT
          pc1.componente_id,
          pc1.frecuencia_horas,
          pc1.cantidad,
          pc1.unidad,
          pc1.opcional

        FROM plan_componentes pc1

        WHERE pc1.plan_id = p.id

          AND NOT EXISTS (
            SELECT 1
            FROM equipo_componentes_excepciones ex1
            WHERE ex1.equipo_id = e.id
              AND ex1.componente_id = pc1.componente_id
              AND ex1.accion = 'EXCLUIR'
          )

        UNION ALL

        SELECT
          ex2.componente_id,
          ex2.frecuencia_horas,
          NULL AS cantidad,
          NULL AS unidad,
          ex2.opcional

        FROM equipo_componentes_excepciones ex2

        WHERE ex2.equipo_id = e.id
          AND ex2.accion = 'AGREGAR'
      ) pc ON true

      JOIN componentes_mantenimiento c
        ON c.id = pc.componente_id

      LEFT JOIN equipo_componentes_excepciones ex
        ON ex.equipo_id = e.id
        AND ex.componente_id = c.id
        AND ex.accion = 'AGREGAR'

      LEFT JOIN LATERAL (
        SELECT
          m2.fecha,
          m2.horometro

        FROM mantenimientos m2

        WHERE m2.equipo_id = e.id
          AND m2.componente_id = c.id

        ORDER BY
          m2.fecha DESC,
          m2.id DESC

        LIMIT 1
      ) m ON true

      WHERE e.id = $1

  AND COALESCE(
    ex.opcional,
    pc.opcional
  ) = FALSE

        AND COALESCE(
          ex.frecuencia_horas,
          pc.frecuencia_horas
        ) > 300

      ORDER BY
        COALESCE(
          ex.frecuencia_horas,
          pc.frecuencia_horas
        ),
        c.nombre
      `,
      [equipoId]
    );

    const mantenimientos = resultado.rows.map((item) => {
      let estado = "Sin historial";

      if (item.horometro_ultimo_mantenimiento !== null) {
        if (item.horas_restantes <= 0) {
          estado = "Vencido";
        } else if (item.horas_restantes <= 200) {
          estado = "Próximo";
        } else {
          estado = "OK";
        }
      }

      return {
        ...item,
        estado,
      };
    });

    res.json(mantenimientos);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar mantenimientos",
    });
  }
});

app.get("/planes-mantenimiento", async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT id, nombre, tipo_equipo, marca, modelo
      FROM planes_mantenimiento
      ORDER BY nombre
    `);

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar planes de mantenimiento",
    });
  }
});

app.get("/planes-mantenimiento/:id/componentes", async (req, res) => {
  const { id } = req.params;

  try {
    const resultado = await pool.query(
      `
      SELECT
        c.id AS componente_id,
        c.nombre,
        c.codigo,
        pc.frecuencia_horas,
        pc.cantidad,
        pc.unidad,
        pc.opcional
      FROM plan_componentes pc
      JOIN componentes_mantenimiento c
        ON c.id = pc.componente_id
      WHERE pc.plan_id = $1
      ORDER BY pc.frecuencia_horas, c.nombre
      `,
      [id]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar componentes del plan",
    });
  }
});

app.post("/equipos/:interno/service-completo", async (req, res) => {
  const { interno } = req.params;

  const {
    fecha,
    horometro,
    secundarios = [],
  } = req.body;

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const equipo = await client.query(
      `
      SELECT id
      FROM equipos
      WHERE interno = $1
      `,
      [interno]
    );

    if (equipo.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        error: "Equipo no encontrado",
      });
    }

    if (!fecha || !horometro) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error: "Fecha y horómetro son obligatorios",
      });
    }

    const equipoId = equipo.rows[0].id;

    // 1. Crear service de motor
    const service = await client.query(
      `
      INSERT INTO services (
        equipo_id,
        fecha,
        horometro,
        tipo,
        observaciones
      )
      VALUES ($1, $2, $3, 'Motor', $4)
      RETURNING *
      `,
      [
        equipoId,
        fecha,
        Number(horometro),
        "Service registrado desde sistema",
      ]
    );

    const serviceId = service.rows[0].id;

    // 2. Registrar filtros especiales
    for (const item of secundarios) {
      await client.query(
        `
        INSERT INTO service_componentes (
          service_id,
          componente_id,
          cambiado,
          motivo,
          observaciones
        )
        VALUES ($1, $2, $3, $4, $5)
        `,
        [
          serviceId,
          item.componente_id,
          Boolean(item.cambiado),
          item.motivo || null,
          item.observaciones || null,
        ]
      );

      // 3. Si se cambió, reiniciamos su contador
      if (item.cambiado) {
        await client.query(
          `
          INSERT INTO mantenimientos (
            equipo_id,
            componente_id,
            fecha,
            horometro,
            observaciones
          )
          VALUES ($1, $2, $3, $4, $5)
          `,
          [
            equipoId,
            item.componente_id,
            fecha,
            Number(horometro),
            item.motivo
              ? `Cambio durante service: ${item.motivo}`
              : "Cambio durante service",
          ]
        );
      }
    }

    await client.query("COMMIT");

    res.status(201).json({
      mensaje: "Service registrado correctamente",
      service: service.rows[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");

    console.error(error);

    res.status(500).json({
      error: "Error al registrar service completo",
    });
  } finally {
    client.release();
  }
});

app.post("/informes-tecnicos", async (req, res) => {
  const {
    interno,
    numero_ot,
    fecha,
    tipo_trabajo,
    horometro,
    cliente,
    contacto_cliente,
    reclamo_cliente,
    trabajo_realizado,
    observaciones,
    estado_final,
    mecanico,
    hora_inicio,
    hora_fin,
    horas_mano_obra,
    movilidad_km,
    ubicacion_id,
    repuestos = [],
  } = req.body;

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Buscar equipo
    const equipo = await client.query(
      `
      SELECT id
      FROM equipos
      WHERE interno = $1
      `,
      [interno]
    );

    if (equipo.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        error: "Equipo no encontrado",
      });
    }

    const equipoId = equipo.rows[0].id;

    // Usar OT física si fue ingresada.
    // Si está vacía, generar una automáticamente.
    const numeroOT =
      numero_ot && numero_ot.trim()
        ? numero_ot.trim()
        : `OT-${Date.now()}`;

    // Guardar informe
    const resultado = await client.query(
      `
      INSERT INTO informes_tecnicos (
        numero_ot,
        equipo_id,
        fecha,
        tipo_trabajo,
        horometro,
        cliente,
        contacto_cliente,
        reclamo_cliente,
        trabajo_realizado,
        observaciones,
        estado_final,
        mecanico,
        hora_inicio,
        hora_fin,
        horas_mano_obra,
        movilidad_km,
        ubicacion_id
      )
      VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11,
        $12, $13, $14, $15,
        $16, $17
      )
      RETURNING *
      `,
      [
        numeroOT,
        equipoId,
        fecha,
        tipo_trabajo,
        horometro ? Number(horometro) : null,
        cliente || null,
        contacto_cliente || null,
        reclamo_cliente || null,
        trabajo_realizado || null,
        observaciones || null,
        estado_final || null,
        mecanico || null,
        hora_inicio || null,
        hora_fin || null,
        horas_mano_obra
          ? Number(horas_mano_obra)
          : null,
        movilidad_km
          ? Number(movilidad_km)
          : null,
        ubicacion_id || null,
      ]
    );

    const informe = resultado.rows[0];

    // Guardar repuestos/materiales utilizados
    for (const repuesto of repuestos) {
      if (!repuesto.descripcion?.trim()) {
        continue;
      }

      await client.query(
        `
        INSERT INTO informe_repuestos (
          informe_id,
          componente_id,
          codigo,
          descripcion,
          cantidad,
          unidad,
          observaciones
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7
        )
        `,
        [
          informe.id,
          repuesto.componente_id || null,
          repuesto.codigo?.trim() || null,
          repuesto.descripcion.trim(),
          repuesto.cantidad
            ? Number(repuesto.cantidad)
            : 1,
          repuesto.unidad || "UN",
          repuesto.observaciones?.trim() || null,
        ]
      );
    }

    await client.query("COMMIT");

    res.status(201).json({
      mensaje: "Informe técnico creado correctamente",
      informe,
      repuestos_guardados: repuestos.length,
    });
  } catch (error) {
    await client.query("ROLLBACK");

    console.error(
      "Error al crear informe técnico:",
      error
    );

    res.status(500).json({
      error: "Error al crear informe técnico",
    });
  } finally {
    client.release();
  }
});

app.post("/ubicaciones", async (req, res) => {
  const { nombre, latitud, longitud } = req.body;

  try {
    if (!nombre || latitud === undefined || longitud === undefined) {
      return res.status(400).json({
        error: "Nombre, latitud y longitud son obligatorios",
      });
    }

    const resultado = await pool.query(
      `
      INSERT INTO ubicaciones (
        nombre,
        latitud,
        longitud,
        activa
      )
      VALUES ($1, $2, $3, TRUE)
      RETURNING id, nombre, latitud, longitud
      `,
      [
        nombre.trim().toUpperCase(),
        Number(latitud),
        Number(longitud),
      ]
    );

    res.status(201).json({
      mensaje: "Ubicación creada correctamente",
      ubicacion: resultado.rows[0],
    });
  } catch (error) {
    console.error("Error al crear ubicación:", error);

    res.status(500).json({
      error: "Error al crear ubicación",
    });
  }
});

app.post("/pendientes", async (req, res) => {
  const {
    interno,
    tipo,
    fecha,
    empresa,
    informado_por,
    descripcion,
    prioridad,
    observaciones,
  } = req.body;

  try {
    if (!interno || !tipo || !descripcion?.trim()) {
      return res.status(400).json({
        error: "Interno, tipo y descripción son obligatorios",
      });
    }

    if (!["CENTRAL", "FINCA"].includes(tipo)) {
      return res.status(400).json({
        error: "Tipo de pendiente no válido",
      });
    }

    // Buscar equipo
    const equipo = await pool.query(
      `
      SELECT id
      FROM equipos
      WHERE interno = $1
      `,
      [interno]
    );

    if (equipo.rows.length === 0) {
      return res.status(404).json({
        error: "Equipo no encontrado",
      });
    }

    const equipoId = equipo.rows[0].id;

    const resultado = await pool.query(
      `
      INSERT INTO pendientes (
        equipo_id,
        tipo,
        fecha,
        empresa,
        informado_por,
        descripcion,
        prioridad,
        estado,
        observaciones
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, 'PENDIENTE', $8
      )
      RETURNING *
      `,
      [
        equipoId,
        tipo,
        fecha || new Date().toISOString().split("T")[0],
        empresa?.trim() || null,
        informado_por?.trim() || null,
        descripcion.trim(),
        prioridad || "NORMAL",
        observaciones?.trim() || null,
      ]
    );

    res.status(201).json({
      mensaje: "Pendiente creado correctamente",
      pendiente: resultado.rows[0],
    });
  } catch (error) {
    console.error("Error al crear pendiente:", error);

    res.status(500).json({
      error: "Error al crear pendiente",
    });
  }
});

app.get("/equipos/:interno/filtros-especiales", async (req, res) => {
  const { interno } = req.params;

  try {
    const resultado = await pool.query(
      `
      SELECT
        e.interno,
        e.horometro_actual,

        p.id AS plan_id,
        p.nombre AS plan,

        c.id AS componente_id,
        c.nombre AS componente,
        c.codigo,

        COALESCE(
          ex.frecuencia_horas,
          pc.frecuencia_horas
        ) AS frecuencia_horas,

        pc.cantidad,
        pc.unidad,

        COALESCE(
          ex.opcional,
          pc.opcional
        ) AS opcional,

        m.fecha AS fecha_ultimo_cambio,
        m.horometro AS horometro_ultimo_cambio,
        m.observaciones,

        (
          e.horometro_actual - m.horometro
        ) AS horas_usadas,

        (
          m.horometro +
          COALESCE(
            ex.frecuencia_horas,
            pc.frecuencia_horas
          )
        ) AS proximo_cambio,

        (
          (
            m.horometro +
            COALESCE(
              ex.frecuencia_horas,
              pc.frecuencia_horas
            )
          ) - e.horometro_actual
        ) AS horas_restantes

      FROM equipos e

      JOIN planes_mantenimiento p
        ON p.id = e.plan_mantenimiento_id

      /*
        COMPONENTES DEL PLAN BASE
        + COMPONENTES AGREGADOS POR EXCEPCIÓN
      */
      JOIN LATERAL (
        SELECT
          pc1.componente_id,
          pc1.frecuencia_horas,
          pc1.cantidad,
          pc1.unidad,
          pc1.opcional

        FROM plan_componentes pc1

        WHERE pc1.plan_id = p.id

          AND NOT EXISTS (
            SELECT 1
            FROM equipo_componentes_excepciones ex1
            WHERE ex1.equipo_id = e.id
              AND ex1.componente_id = pc1.componente_id
              AND ex1.accion = 'EXCLUIR'
          )

        UNION ALL

        SELECT
          ex2.componente_id,
          ex2.frecuencia_horas,
          NULL AS cantidad,
          NULL AS unidad,
          ex2.opcional

        FROM equipo_componentes_excepciones ex2

        WHERE ex2.equipo_id = e.id
          AND ex2.accion = 'AGREGAR'
      ) pc ON true

      JOIN componentes_mantenimiento c
        ON c.id = pc.componente_id

      LEFT JOIN equipo_componentes_excepciones ex
        ON ex.equipo_id = e.id
        AND ex.componente_id = c.id
        AND ex.accion = 'AGREGAR'

      LEFT JOIN LATERAL (
        SELECT
          m2.fecha,
          m2.horometro,
          m2.observaciones

        FROM mantenimientos m2

        WHERE m2.equipo_id = e.id
          AND m2.componente_id = c.id

        ORDER BY
          m2.fecha DESC,
          m2.id DESC

        LIMIT 1
      ) m ON true

      WHERE e.interno = $1

        AND COALESCE(
          ex.opcional,
          pc.opcional
        ) = TRUE

      ORDER BY
        COALESCE(
          ex.frecuencia_horas,
          pc.frecuencia_horas
        ),
        c.nombre
      `,
      [interno]
    );

    const filtros = resultado.rows.map((item) => {
      let estado = "Sin historial";

      if (item.horometro_ultimo_cambio !== null) {
        if (item.horas_restantes <= 0) {
          estado = "Vencido";
        } else if (item.horas_restantes <= 50) {
          estado = "Próximo";
        } else {
          estado = "OK";
        }
      }

      return {
        ...item,
        estado,
      };
    });

    res.json(filtros);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar filtros especiales",
    });
  }
});


app.put("/equipos/id/:equipoId/dar-de-baja", async (req, res) => {
  const equipoId = Number(req.params.equipoId);


  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  const {
    fecha_fin,
    horometro_fin,
    motivo_baja,
    ubicacion_actual,
    observacion_baja,
  } = req.body;

  const client = await pool.connect();

  try {
    if (
  !fecha_fin ||
  horometro_fin === "" ||
  horometro_fin === null ||
  horometro_fin === undefined ||
  !motivo_baja ||
  !ubicacion_actual
) {
      return res.status(400).json({
        error:
          "Fecha, horómetro, motivo y ubicación son obligatorios.",
      });
    }

    await client.query("BEGIN");

    const equipo = await client.query(
  `
  SELECT id, interno, tipo, grupo_numeracion
  FROM equipos
  WHERE id = $1
  FOR UPDATE
  `,
  [equipoId]
);

    if (equipo.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

        const contratoActivo = await client.query(
      `
      SELECT id, horometro_inicio
      FROM contratos_equipos
      WHERE equipo_id = $1
        AND activo = true
      ORDER BY fecha_inicio DESC, id DESC
      LIMIT 1
      `,
      [equipoId]
    );

    if (contratoActivo.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error: "El equipo no tiene un contrato activo.",
      });
    }

    const contrato = contratoActivo.rows[0];

    if (
      Number(horometro_fin) <
      Number(contrato.horometro_inicio)
    ) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error:
          "El horómetro de baja no puede ser menor al horómetro de inicio.",
      });
    }

    const contratoActualizado = await client.query(
      `
      UPDATE contratos_equipos
      SET
        activo = false,
        fecha_fin = $1,
        horometro_fin = $2,
        motivo_baja = $3,
        observacion_baja = $4
      WHERE id = $5
      RETURNING *
      `,
      [
        fecha_fin,
        Number(horometro_fin),
        motivo_baja,
        observacion_baja || null,
        contrato.id,
      ]
    );

    await client.query(
      `
      UPDATE equipos
      SET
        ubicacion_actual = $1,
        horometro_actual = $2
      WHERE id = $3
      `,
      [
        ubicacion_actual,
        Number(horometro_fin),
        equipoId,
      ]
    );

    await client.query(
      `
      INSERT INTO horometros (
        equipo_id,
        fecha,
        horometro
      )
      VALUES ($1, $2, $3)
      `,
      [
        equipoId,
        fecha_fin,
        Number(horometro_fin),
      ]
    );

    await client.query("COMMIT");

    res.json({
  mensaje: `Interno ${equipo.rows[0].interno || "Sin interno"} dado de baja correctamente.`,
  equipo_id: equipoId,
  contrato: contratoActualizado.rows[0],
  ubicacion_actual,
});
  } catch (error) {
    await client.query("ROLLBACK");

    console.error(error);

    res.status(500).json({
      error: "Error al dar de baja el equipo.",
    });
  } finally {
    client.release();
  }
});

app.get("/equipos-inactivos", async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT
        e.interno,
        e.tipo,
        e.marca,
        e.modelo,
        e.horometro_actual,
        e.ubicacion_actual,

        c.empresa,
        c.ubicacion AS ultima_ubicacion_trabajo,
        c.fecha_inicio,
        c.horometro_inicio,
        c.fecha_fin,
        c.horometro_fin,
        c.motivo_baja,
        c.observacion_baja,

        (
          c.horometro_fin - c.horometro_inicio
        ) AS horas_trabajadas

      FROM equipos e

      JOIN LATERAL (
        SELECT
          c2.*
        FROM contratos_equipos c2
        WHERE c2.equipo_id = e.id
          AND c2.activo = false
        ORDER BY c2.fecha_fin DESC, c2.id DESC
        LIMIT 1
      ) c ON true

      WHERE NOT EXISTS (
        SELECT 1
        FROM contratos_equipos ca
        WHERE ca.equipo_id = e.id
          AND ca.activo = true
      )

      ORDER BY CAST(e.interno AS INTEGER) ASC;
    `);

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar equipos inactivos",
    });
  }
});

app.get("/equipos/:interno/historial-trabajo", async (req, res) => {
  const { interno } = req.params;

  try {
    const resultado = await pool.query(
      `
      SELECT
        c.id,
        e.interno,
        c.empresa,
        c.ubicacion,
        c.fecha_inicio,
        c.fecha_fin,
        c.horometro_inicio,
        c.horometro_fin,
        c.activo,
        c.motivo_baja,
        c.observacion_baja,

        CASE
          WHEN c.horometro_fin IS NOT NULL
          THEN c.horometro_fin - c.horometro_inicio
          ELSE NULL
        END AS horas_trabajadas

      FROM contratos_equipos c

      JOIN equipos e
        ON e.id = c.equipo_id

      WHERE e.interno = $1

      ORDER BY c.fecha_inicio DESC, c.id DESC;
      `,
      [interno]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al consultar historial:", error);

    res.status(500).json({
      error: "Error al consultar historial del equipo",
    });
  }
});

app.get("/historial-equipos", async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT
        c.id,
        e.interno,
        e.tipo,
        c.empresa,
        c.ubicacion,
        c.fecha_inicio,
        c.fecha_fin,
        c.horometro_inicio,
        c.horometro_fin,
        c.tipo_contrato,
        c.activo,
        c.motivo_baja,
        c.observacion_baja,

        CASE
          WHEN c.horometro_fin IS NOT NULL
          THEN c.horometro_fin - c.horometro_inicio
          ELSE NULL
        END AS horas_trabajadas

      FROM contratos_equipos c

      JOIN equipos e
        ON e.id = c.equipo_id

      ORDER BY c.fecha_inicio DESC, c.id DESC;
    `);

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al consultar historial general:", error);

    res.status(500).json({
      error: "Error al consultar historial general de equipos",
    });
  }
});


app.get("/equipos/:interno/ultimos-horometros", async (req, res) => {
  const { interno } = req.params;

  try {
    const resultado = await pool.query(
      `
      SELECT
        h.fecha,
        h.horometro
      FROM horometros h
      JOIN equipos e ON e.id = h.equipo_id
      WHERE e.interno = $1
      ORDER BY h.fecha DESC, h.id DESC
      LIMIT 2
      `,
      [interno]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Error al consultar últimos horómetros",
    });
  }
});

app.get("/ubicaciones", async (req, res) => {
  try {
    const resultado = await pool.query(
      `
      SELECT
        id,
        nombre,
        latitud,
        longitud
      FROM ubicaciones
      WHERE activa = TRUE
      ORDER BY nombre
      `
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al consultar ubicaciones:", error);

    res.status(500).json({
      error: "Error al consultar ubicaciones",
    });
  }
});

app.get("/distancia-traslado/:ubicacionId", async (req, res) => {
  const { ubicacionId } = req.params;

  try {
    // Base fija TM ROLDAN
    const origen = await pool.query(
      `
      SELECT id, nombre, latitud, longitud
      FROM ubicaciones
      WHERE id = 195
      `
    );

    if (origen.rows.length === 0) {
      return res.status(404).json({
        error: "No se encontró la ubicación de TM ROLDAN",
      });
    }

    // Destino seleccionado en la OT
    const destino = await pool.query(
      `
      SELECT id, nombre, latitud, longitud
      FROM ubicaciones
      WHERE id = $1
        AND activa = TRUE
      `,
      [ubicacionId]
    );

    if (destino.rows.length === 0) {
      return res.status(404).json({
        error: "Ubicación de destino no encontrada",
      });
    }

    const base = origen.rows[0];
    const lugar = destino.rows[0];

    // OSRM utiliza longitud,latitud
    const url =
      `https://router.project-osrm.org/route/v1/driving/` +
      `${base.longitud},${base.latitud};` +
      `${lugar.longitud},${lugar.latitud}` +
      `?overview=false`;

    const respuestaRuta = await fetch(url);

    if (!respuestaRuta.ok) {
      throw new Error("No se pudo consultar la ruta");
    }

    const datosRuta = await respuestaRuta.json();

    if (!datosRuta.routes || datosRuta.routes.length === 0) {
      return res.status(404).json({
        error: "No se encontró una ruta hacia esa ubicación",
      });
    }

    const ruta = datosRuta.routes[0];

    // OSRM devuelve metros y segundos
    const distanciaIdaKm = ruta.distance / 1000;
    const duracionIdaMin = ruta.duration / 60;

    res.json({
      origen: base.nombre,
      destino: lugar.nombre,

      distancia_ida_km: Number(
        distanciaIdaKm.toFixed(1)
      ),

      distancia_total_km: Number(
        (distanciaIdaKm * 2).toFixed(1)
      ),

      duracion_ida_min: Math.round(
        duracionIdaMin
      ),
    });
  } catch (error) {
    console.error(
      "Error calculando traslado:",
      error
    );

    res.status(500).json({
      error: "Error al calcular el traslado",
    });
  }
});

app.get("/componentes/buscar", async (req, res) => {
  const { q } = req.query;

  try {
    if (!q || q.trim().length < 2) {
      return res.json([]);
    }

    const busqueda = `%${q.trim()}%`;

    const resultado = await pool.query(
      `
      SELECT
        id,
        nombre,
        codigo
      FROM componentes_mantenimiento
      WHERE
        nombre ILIKE $1
        OR codigo ILIKE $1
      ORDER BY nombre
      LIMIT 10
      `,
      [busqueda]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error buscando componentes:", error);

    res.status(500).json({
      error: "Error al buscar componentes",
    });
  }
});

app.get("/componentes/buscar", async (req, res) => {
  const { q } = req.query;

  try {
    if (!q || q.trim().length < 2) {
      return res.json([]);
    }

    const busqueda = `%${q.trim()}%`;

    const resultado = await pool.query(
      `
      SELECT
        id,
        nombre,
        codigo
      FROM componentes_mantenimiento
      WHERE
        nombre ILIKE $1
        OR codigo ILIKE $1
      ORDER BY nombre
      LIMIT 10
      `,
      [busqueda]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error buscando componentes:", error);

    res.status(500).json({
      error: "Error al buscar componentes",
    });
  }
});

app.get("/pendientes", async (req, res) => {
  const { tipo } = req.query;

  try {
    const valores = [];
    let filtroTipo = "";

    if (tipo) {
      valores.push(tipo);
      filtroTipo = `AND p.tipo = $${valores.length}`;
    }

    const resultado = await pool.query(
      `
      SELECT
        p.id,
        p.fecha,
        p.tipo,
        p.empresa,
        p.informado_por,
        p.descripcion,
        p.prioridad,
        p.estado,
        p.observaciones,

        e.id AS equipo_id,
        e.interno,
        e.tipo AS equipo,
        e.marca,
        e.modelo

      FROM pendientes p

      INNER JOIN equipos e
        ON e.id = p.equipo_id

      WHERE p.estado <> 'FINALIZADO'
      ${filtroTipo}

      ORDER BY
        CASE
          WHEN p.prioridad = 'URGENTE' THEN 1
          ELSE 2
        END,
        p.fecha DESC,
        p.id DESC
      `,
      valores
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error consultando pendientes:", error);

    res.status(500).json({
      error: "Error al consultar pendientes",
    });
  }
});

app.get("/pendientes-finalizados", async (req, res) => {
  const { interno, tipo, empresa } = req.query;

  try {
    const valores = [];
    const filtros = [
      "p.estado = 'FINALIZADO'"
    ];

    if (interno?.trim()) {
      valores.push(interno.trim());
      filtros.push(
        `CAST(e.interno AS TEXT) ILIKE $${valores.length}`
      );

      valores[valores.length - 1] =
        `%${interno.trim()}%`;
    }

    if (tipo?.trim()) {
      valores.push(tipo.trim());
      filtros.push(
        `p.tipo = $${valores.length}`
      );
    }

    if (empresa?.trim()) {
      valores.push(`%${empresa.trim()}%`);
      filtros.push(
        `p.empresa ILIKE $${valores.length}`
      );
    }

    const resultado = await pool.query(
      `
      SELECT
        p.id,
        p.fecha,
        p.fecha_finalizacion,
        p.tipo,
        p.empresa,
        p.informado_por,
        p.descripcion,
        p.prioridad,
        p.estado,
        p.solucion,
        p.observaciones,

        e.id AS equipo_id,
        e.interno,
        e.tipo AS equipo,
        e.marca,
        e.modelo

      FROM pendientes p

      INNER JOIN equipos e
        ON e.id = p.equipo_id

      WHERE ${filtros.join(" AND ")}

      ORDER BY
        p.fecha_finalizacion DESC,
        p.id DESC
      `,
      valores
    );

    res.json(resultado.rows);

  } catch (error) {
    console.error(
      "Error consultando pendientes finalizados:",
      error
    );

    res.status(500).json({
      error:
        "Error al consultar pendientes finalizados",
    });
  }
});

app.get("/flota/:id/lecturas", async (req, res) => {
  const { id } = req.params;

  try {
    const resultado = await pool.query(
      `
        SELECT
          id,
          equipo_id,
          fecha,
          kilometraje,
          observaciones,
          creado_en
        FROM flota_lecturas
        WHERE equipo_id = $1
        ORDER BY fecha DESC, id DESC
      `,
      [id]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al obtener lecturas de flota:", error);

    res.status(500).json({
      error: "Error al obtener el historial de kilometraje.",
    });
  }
});

app.get("/flota/alertas", async (req, res) => {
  try {
    const resultado = await pool.query(`
      WITH ultimos_mantenimientos AS (
        SELECT DISTINCT ON (fm.equipo_id, fm.tipo)
          fm.id,
          fm.equipo_id,
          fm.tipo,
          fm.fecha,
          fm.kilometraje,
          fm.frecuencia_km,
          fm.codigo_repuesto,
          fm.observaciones
        FROM flota_mantenimientos fm
        ORDER BY
          fm.equipo_id,
          fm.tipo,
          fm.fecha DESC,
          fm.kilometraje DESC,
          fm.id DESC
      )

      SELECT
        e.id AS equipo_id,
        e.patente,
        e.marca,
        e.modelo,
        COALESCE(e.kilometraje_actual, 0) AS kilometraje_actual,

        um.id AS mantenimiento_id,
        um.tipo,
        um.fecha,
        um.kilometraje AS kilometraje_mantenimiento,
        um.frecuencia_km,
        um.codigo_repuesto,
        um.observaciones,

        (
          um.kilometraje + um.frecuencia_km
        ) AS proximo_mantenimiento,

        (
          (um.kilometraje + um.frecuencia_km)
          - COALESCE(e.kilometraje_actual, 0)
        ) AS km_restantes,

        CASE
          WHEN (
            (um.kilometraje + um.frecuencia_km)
            - COALESCE(e.kilometraje_actual, 0)
          ) <= 0
            THEN 'VENCIDO'

          WHEN (
            (um.kilometraje + um.frecuencia_km)
            - COALESCE(e.kilometraje_actual, 0)
          ) <= 3000
            THEN 'PRÓXIMO'

          ELSE 'EN TIEMPO'
        END AS estado

      FROM equipos e

      INNER JOIN ultimos_mantenimientos um
        ON um.equipo_id = e.id

      WHERE e.categoria = 'FLOTA'

      ORDER BY
        CASE
          WHEN (
            (um.kilometraje + um.frecuencia_km)
            - COALESCE(e.kilometraje_actual, 0)
          ) <= 0
            THEN 1

          WHEN (
            (um.kilometraje + um.frecuencia_km)
            - COALESCE(e.kilometraje_actual, 0)
          ) <= 3000
            THEN 2

          ELSE 3
        END,
        km_restantes ASC;
    `);

    res.json(resultado.rows);
  } catch (error) {
    console.error(
      "Error al obtener alertas de flota:",
      error,
    );

    res.status(500).json({
      error: "Error al obtener las alertas de flota.",
    });
  }
});

app.get("/flota/:id/mantenimientos", async (req, res) => {
  const { id } = req.params;

  try {
    const resultado = await pool.query(
      `
      SELECT
        id,
        equipo_id,
        tipo,
        fecha,
        kilometraje,
        frecuencia_km,
        codigo_repuesto,
        observaciones,
        creado_en
      FROM flota_mantenimientos
      WHERE equipo_id = $1
      ORDER BY fecha DESC, kilometraje DESC, id DESC
      `,
      [id],
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error(
      "Error al obtener mantenimientos de flota:",
      error,
    );

    res.status(500).json({
      error: "Error al obtener los mantenimientos.",
    });
  }
});


app.get("/equipos/id/:equipoId/horometros", async (req, res) => {
  const equipoId = Number(req.params.equipoId);

  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  try {
    const resultado = await pool.query(
      `
      SELECT
        h.id,
        h.fecha,
        h.horometro
      FROM horometros h
      WHERE h.equipo_id = $1
      ORDER BY h.fecha DESC, h.id DESC
      `,
      [equipoId]
    );

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al consultar horómetros:", error);

    res.status(500).json({
      error: "Error al consultar historial de horómetros.",
    });
  }
});


app.post("/equipos/:id/salida-castillo", async (req, res) => {
  const equipoId = Number(req.params.id);
  const { fecha_salida, observaciones, motivo } = req.body;

  if (!Number.isInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "Equipo inválido.",
    });
  }

  if (
    typeof fecha_salida !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(fecha_salida)
  ) {
    return res.status(400).json({
      error: "Ingresá una fecha de salida válida.",
    });
  }

  let cliente;

  try {
    cliente = await pool.connect();
    await cliente.query("BEGIN");

    const equipo = await cliente.query(
      `SELECT id, ubicacion_actual
       FROM equipos
       WHERE id = $1
       FOR UPDATE`,
      [equipoId],
    );

    if (equipo.rows.length === 0) {
      await cliente.query("ROLLBACK");
      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

    const origen = equipo.rows[0].ubicacion_actual?.trim();

    if (!origen || origen.toUpperCase() === "CASTILLO") {
      await cliente.query("ROLLBACK");
      return res.status(400).json({
        error: "Verificá la ubicación actual del equipo.",
      });
    }

    const pendientes = await cliente.query(
      `SELECT id
       FROM movimientos_equipos
       WHERE equipo_id = $1
         AND fecha_regreso IS NULL`,
      [equipoId],
    );

    if (pendientes.rows.length > 0) {
      await cliente.query("ROLLBACK");
      return res.status(409).json({
        error: "El equipo ya tiene un traslado pendiente.",
      });
    }

    const resultado = await cliente.query(
      `INSERT INTO movimientos_equipos
       (
         equipo_id,
         ubicacion_origen,
         ubicacion_destino,
         motivo,
         fecha_salida,
         observaciones
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        equipoId,
        origen,
        "Castillo",
        typeof motivo === "string" && motivo.trim()
  ? motivo.trim()
  : "Pintura y control de instalación eléctrica",
        fecha_salida,
        observaciones?.trim() || null,
      ],
    );

    await cliente.query(
      `UPDATE equipos
       SET ubicacion_actual = $1
       WHERE id = $2`,
      ["Castillo", equipoId],
    );

    await cliente.query("COMMIT");

    res.status(201).json({
      mensaje: "Salida a Castillo registrada.",
      ubicacion_actual: "Castillo",
      movimiento: resultado.rows[0],
    });
  } catch (error) {
    if (cliente) await cliente.query("ROLLBACK");
    console.error("Error al registrar salida:", error);

    res.status(500).json({
      error: "No se pudo registrar la salida.",
    });
  } finally {
    if (cliente) cliente.release();
  }
});


app.post("/equipos/id/:equipoId/salida", async (req, res) => {
  const equipoId = Number(req.params.equipoId);

  const {
    ubicacion_destino,
    fecha_salida,
    otro_destino = "",
    motivo = "",
    observaciones = "",
  } = req.body;

  const destinosPermitidos = [
    "Santa Isabel",
    "Finca Sofia",
    "Finca Salinas",
    "Finca Lules",
    "Castillo",
    "Otros",
  ];


if (
  ubicacion_destino === "Otros" &&
  (
    typeof otro_destino !== "string" ||
    otro_destino.trim().length < 2 ||
    otro_destino.trim().length > 100
  )
) {
  return res.status(400).json({
    error: "Ingresá una empresa o destino válido.",
  });
}

const destinoFinal =
  ubicacion_destino === "Otros"
    ? otro_destino.trim()
    : ubicacion_destino;


  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  if (
    !destinosPermitidos.includes(ubicacion_destino) ||
    typeof fecha_salida !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(fecha_salida)
  ) {
    return res.status(400).json({
      error: "Destino o fecha de salida inválidos.",
    });
  }

  const fechaValidada = new Date(
    `${fecha_salida}T00:00:00Z`
  );

  if (
    Number.isNaN(fechaValidada.getTime()) ||
    fechaValidada.toISOString().slice(0, 10) !== fecha_salida
  ) {
    return res.status(400).json({
      error: "La fecha de salida no es válida.",
    });
  }

  let cliente;

  try {
    cliente = await pool.connect();
    await cliente.query("BEGIN");

    const equipo = await cliente.query(
      `
      SELECT id, interno, ubicacion_actual
      FROM equipos
      WHERE id = $1
      FOR UPDATE
      `,
      [equipoId]
    );

    if (equipo.rows.length === 0) {
      await cliente.query("ROLLBACK");

      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

    const ubicacionOrigen =
      equipo.rows[0].ubicacion_actual?.trim() || "";

    const normalizar = (valor) =>
      valor
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase();

    const ubicacionesPredio = [
      "TALLER",
      "EXTERIOR DEL TALLER",
      "GALPON",
      "EXHIBICION",
      "EXHIBIDA",
    ];

    const destinoNormalizado = normalizar(destinoFinal.trim());

    if (
  ubicacionesPredio.includes(destinoNormalizado) ||
  destinoNormalizado === "CASTILLO" ||
  destinoNormalizado === normalizar(ubicacionOrigen)
) {
  await cliente.query("ROLLBACK");

  return res.status(400).json({
    error: "Seleccioná un destino externo válido.",
  });
}

    if (
      !ubicacionesPredio.includes(normalizar(ubicacionOrigen))
    ) {
      await cliente.query("ROLLBACK");

      return res.status(409).json({
        error:
          "El equipo no está registrado dentro del predio del taller.",
      });
    }

    // Evitar dos salidas abiertas para el mismo equipo
    const movimientoPendiente = await cliente.query(
      `
      SELECT id
      FROM movimientos_equipos
      WHERE equipo_id = $1
        AND fecha_regreso IS NULL
      LIMIT 1
      `,
      [equipoId]
    );

    if (movimientoPendiente.rows.length > 0) {
      await cliente.query("ROLLBACK");

      return res.status(409).json({
        error:
          "El equipo tiene un movimiento pendiente de regreso.",
      });
    }

    const movimiento = await cliente.query(
      `
      INSERT INTO movimientos_equipos (
        equipo_id,
        ubicacion_origen,
        ubicacion_destino,
        fecha_salida,
        motivo,
        observaciones
      )
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
      `,
      [
  equipoId,
  ubicacionOrigen,
  destinoFinal,
  fecha_salida,
  motivo || null,
  observaciones || null,
]
    );

    await cliente.query(
  `
  UPDATE equipos
  SET ubicacion_actual = $1
  WHERE id = $2
  `,
  [destinoFinal, equipoId]
);

    await cliente.query("COMMIT");

    res.json({
  mensaje: "Salida registrada correctamente.",
  equipo_id: equipoId,
  ubicacion_actual: destinoFinal,
  movimiento: movimiento.rows[0],
});

  } catch (error) {
    if (cliente) {
      await cliente.query("ROLLBACK").catch(console.error);
    }

    console.error("Error al registrar salida:", error);

    res.status(500).json({
      error: "No se pudo registrar la salida del equipo.",
    });
  } finally {
    if (cliente) cliente.release();
  }
});



app.patch("/equipos/:id/regreso-castillo", async (req, res) => {
  const equipoId = Number(req.params.id);
  const { fecha_regreso } = req.body;

  if (!Number.isInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "Equipo inválido.",
    });
  }

  if (
    typeof fecha_regreso !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(fecha_regreso)
  ) {
    return res.status(400).json({
      error: "Ingresá una fecha de regreso válida.",
    });
  }

  let cliente;

  try {
    cliente = await pool.connect();
    await cliente.query("BEGIN");

    const equipo = await cliente.query(
      `SELECT id, ubicacion_actual
       FROM equipos
       WHERE id = $1
       FOR UPDATE`,
      [equipoId],
    );

    if (equipo.rows.length === 0) {
      await cliente.query("ROLLBACK");
      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

    const resultado = await cliente.query(
      `SELECT *
       FROM movimientos_equipos
       WHERE equipo_id = $1
         AND UPPER(TRIM(ubicacion_destino)) = 'CASTILLO'
         AND fecha_regreso IS NULL
       ORDER BY id DESC
       LIMIT 1
       FOR UPDATE`,
      [equipoId],
    );

    if (resultado.rows.length === 0) {
      await cliente.query("ROLLBACK");
      return res.status(404).json({
        error: "No existe una salida a Castillo pendiente.",
      });
    }

    const movimiento = resultado.rows[0];

    if (
      String(equipo.rows[0].ubicacion_actual).trim().toUpperCase()
      !== "CASTILLO"
    ) {
      await cliente.query("ROLLBACK");
      return res.status(409).json({
        error: "La ubicación actual no coincide con el traslado.",
      });
    }

    await cliente.query(
      `UPDATE movimientos_equipos
       SET fecha_regreso = $1
       WHERE id = $2`,
      [fecha_regreso, movimiento.id],
    );

    await cliente.query(
      `UPDATE equipos
       SET ubicacion_actual = $1
       WHERE id = $2`,
      [movimiento.ubicacion_origen, equipoId],
    );

    await cliente.query("COMMIT");

    res.json({
      mensaje: "Regreso registrado correctamente.",
      ubicacion_actual: movimiento.ubicacion_origen,
    });
  } catch (error) {
    if (cliente) await cliente.query("ROLLBACK");

    console.error("Error al registrar regreso:", error);

    res.status(
      error.code === "23514" ? 400 : 500
    ).json({
      error:
        error.code === "23514"
          ? "La fecha de regreso no puede ser anterior a la salida."
          : "No se pudo registrar el regreso.",
    });
  } finally {
    if (cliente) cliente.release();
  }
});

/* =========================================
   RELEVAMIENTO SEMANAL - EQUIPOS EN TALLER
========================================= */

const enPredioSQL = `UPPER(TRIM(COALESCE(ubicacion_actual, ''))) IN (
  'TALLER', 'EXTERIOR DEL TALLER', 'GALPÓN', 'GALPON',
  'EXHIBICIÓN', 'EXHIBICION', 'EXHIBIDA'
)`;

app.get("/relevamientos/taller/equipos", async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT
        id,
        interno,
        tipo,
        marca,
        modelo,
        grupo_numeracion,
        ubicacion_actual,
        estado_actual,
        horometro_actual,
        responsable
      FROM equipos
      WHERE ${enPredioSQL}
      ORDER BY
        CASE
          WHEN TRIM(COALESCE(interno, '')) ~ '^[0-9]+$'
          THEN TRIM(interno)::INTEGER
        END NULLS LAST,
        interno,
        id
    `);

    res.json(resultado.rows);

  } catch (error) {
    console.error(
      "Error al obtener equipos del taller:",
      error
    );

    res.status(500).json({
      error: "No se pudieron cargar los equipos del taller.",
    });
  }
});

/* =========================================
   RELEVAMIENTO - INICIAR SEMANA
========================================= */

app.post("/relevamientos/semanales", async (req, res) => {
  const { fecha_semana } = req.body;

  if (
    typeof fecha_semana !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(fecha_semana)
  ) {
    return res.status(400).json({
      error: "Ingresá una fecha válida.",
    });
  }

  const fecha = new Date(`${fecha_semana}T00:00:00Z`);

  if (
    Number.isNaN(fecha.getTime()) ||
    fecha.toISOString().slice(0, 10) !== fecha_semana ||
    fecha.getUTCDay() !== 1
  ) {
    return res.status(400).json({
      error: "El relevamiento debe corresponder a un lunes.",
    });
  }

  try {
    const resultado = await pool.query(
      `
      INSERT INTO relevamientos_semanales (fecha_semana)
      VALUES ($1)
      ON CONFLICT (fecha_semana) DO NOTHING
      RETURNING id
      `,
      [fecha_semana],
    );

    let id = resultado.rows[0]?.id;

    if (!id) {
      const existente = await pool.query(
        `
        SELECT id
        FROM relevamientos_semanales
        WHERE fecha_semana = $1
        `,
        [fecha_semana],
      );

      id = existente.rows[0]?.id;
    }

    res.status(resultado.rows.length ? 201 : 200).json({
      id,
      fecha_semana,
      mensaje: resultado.rows.length
        ? "Relevamiento semanal creado correctamente."
        : "El relevamiento de esa semana ya existe.",
    });
  } catch (error) {
    console.error("Error al crear relevamiento:", error);

    res.status(500).json({
      error: "No se pudo iniciar el relevamiento.",
    });
  }
});


/* =========================================
   RELEVAMIENTO - GUARDAR ESTADO DE EQUIPO
========================================= */

app.put(
  "/relevamientos/semanales/:semanaId/equipos/:equipoId",
  async (req, res) => {
    const semanaId = Number(req.params.semanaId);
    const equipoId = Number(req.params.equipoId);

    const {
      estado,
      observacion = "",
      prioridad = "MEDIA",
      responsable = "",
    } = req.body;

    const estadosValidos = [
      "LISTO",
      "ALISTAR",
      "REPARANDO",
      "PAUSADO",
      "EN_CONTROL",
      "ESPERA_REPUESTO",
      "EXHIBICION",
      "OTRO",
    ];

    if (
      !Number.isSafeInteger(semanaId) ||
      semanaId <= 0 ||
      !Number.isSafeInteger(equipoId) ||
      equipoId <= 0
    ) {
      return res.status(400).json({
        error: "Identificador de semana o equipo inválido.",
      });
    }

    if (
      !estadosValidos.includes(estado) ||
      !["BAJA", "MEDIA", "ALTA"].includes(prioridad)
    ) {
      return res.status(400).json({
        error: "Estado o prioridad inválidos.",
      });
    }

    let cliente;

    try {
      cliente = await pool.connect();
      await cliente.query("BEGIN");

      const semana = await cliente.query(
        "SELECT id FROM relevamientos_semanales WHERE id = $1",
        [semanaId],
      );

      if (semana.rows.length === 0) {
        await cliente.query("ROLLBACK");
        return res.status(404).json({
          error: "La semana seleccionada no existe.",
        });
      }

      const equipo = await cliente.query(
        `SELECT id, ubicacion_actual
         FROM equipos
         WHERE id = $1
         FOR UPDATE`,
        [equipoId],
      );

      if (equipo.rows.length === 0) {
        await cliente.query("ROLLBACK");
        return res.status(404).json({
          error: "Equipo no encontrado.",
        });
      }

      const existente = await cliente.query(
        `SELECT ubicacion_registrada
         FROM relevamientos_detalle
         WHERE relevamiento_id = $1 AND equipo_id = $2`,
        [semanaId, equipoId],
      );

      
const ubicacionActual =
  equipo.rows[0].ubicacion_actual?.trim() || "";

// Normalizar mayúsculas y acentos.
const ubicacionNormalizada = ubicacionActual
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toUpperCase();

// Ubicaciones que pertenecen al predio del taller.
const ubicacionesPermitidas = new Set([
  "TALLER",
  "EXTERIOR DEL TALLER",
  "GALPON",
  "EXHIBICION",
  "EXHIBIDA",
]);

const equipoEnPredio = ubicacionesPermitidas.has(
  ubicacionNormalizada
);

// Los equipos fuera del predio no pueden ingresar
// como nuevos registros del relevamiento.
// Los registros históricos existentes sí pueden corregirse.
if (existente.rows.length === 0 && !equipoEnPredio) {
  await cliente.query("ROLLBACK");

  return res.status(409).json({
    error:
      "El equipo no se encuentra dentro del predio del taller.",
  });
}

      const resultado = await cliente.query(
        `INSERT INTO relevamientos_detalle (
          relevamiento_id,
          equipo_id,
          estado,
          observacion,
          ubicacion_registrada,
          responsable,
          prioridad
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (relevamiento_id, equipo_id)
        DO UPDATE SET
          estado = EXCLUDED.estado,
          observacion = EXCLUDED.observacion,
          responsable = EXCLUDED.responsable,
          prioridad = EXCLUDED.prioridad,
          actualizado_en = NOW()
        RETURNING *`,
        [
          semanaId,
          equipoId,
          estado,
          observacion,
          ubicacionActual,
          responsable,
          prioridad,
        ],
      );

      await cliente.query("COMMIT");

      res.json({
        mensaje: "Control semanal guardado correctamente.",
        registro: resultado.rows[0],
      });
    } catch (error) {
      if (cliente) await cliente.query("ROLLBACK");

      console.error("Error al guardar relevamiento:", error);

      res.status(500).json({
        error: "No se pudo guardar el relevamiento.",
      });
    } finally {
      if (cliente) cliente.release();
    }
  },
);


/* =========================================
   RELEVAMIENTO - CONSULTAR DETALLE SEMANAL
========================================= */

app.get(
  "/relevamientos/semanales/:semanaId/detalles",
  async (req, res) => {
    const semanaId = Number(req.params.semanaId);

    if (!Number.isSafeInteger(semanaId) || semanaId <= 0) {
      return res.status(400).json({
        error: "Semana inválida.",
      });
    }

    try {
      const resultado = await pool.query(
        `SELECT
          rd.id,
          rd.relevamiento_id,
          rd.equipo_id,
          e.interno,
          e.tipo,
          e.marca,
          e.modelo,
          rd.estado,
          rd.observacion,
          rd.ubicacion_registrada,
          rd.responsable,
          rd.prioridad,
          rd.actualizado_en
        FROM relevamientos_detalle rd
        JOIN equipos e ON e.id = rd.equipo_id
        WHERE rd.relevamiento_id = $1
        ORDER BY
          CASE
            WHEN TRIM(e.interno) ~ '^[0-9]+$'
            THEN TRIM(e.interno)::INTEGER
          END NULLS LAST,
          e.interno`,
        [semanaId],
      );

      res.json(resultado.rows);
    } catch (error) {
      console.error("Error al consultar relevamiento:", error);

      res.status(500).json({
        error: "No se pudo consultar el relevamiento.",
      });
    }
  },
);


/* ============================================
   OBSERVACIONES DEL ÚLTIMO RELEVAMIENTO ANTERIOR
============================================ */

app.get(
  "/relevamientos/semanales/:semanaId/observaciones-anteriores",
  async (req, res) => {
    const semanaId = Number(req.params.semanaId);

    if (!Number.isSafeInteger(semanaId) || semanaId <= 0) {
      return res.status(400).json({
        error: "ID de semana inválido.",
      });
    }

    try {
      const resultado = await pool.query(
        `
        SELECT DISTINCT ON (rd.equipo_id)
          rd.equipo_id,
          COALESCE(rd.observacion, '') AS observacion

        FROM relevamientos_detalle rd

        INNER JOIN relevamientos_semanales anterior
          ON anterior.id = rd.relevamiento_id

        INNER JOIN relevamientos_semanales actual
          ON actual.id = $1

        WHERE anterior.fecha_semana < actual.fecha_semana

        ORDER BY
          rd.equipo_id,
          anterior.fecha_semana DESC,
          rd.id DESC
        `,
        [semanaId]
      );

      return res.json(resultado.rows);

    } catch (error) {
      console.error(
        "Error al consultar observaciones anteriores:",
        error
      );

      return res.status(500).json({
        error: "No se pudieron recuperar las observaciones anteriores.",
      });
    }
  }
);



/* ============================================
   CAMBIAR UBICACIÓN DENTRO DEL PREDIO
============================================ */

app.patch("/equipos/id/:equipoId/ubicacion-interna", async (req, res) => {
  const equipoId = Number(req.params.equipoId);
  const { ubicacion_destino } = req.body;

  const normalizar = (valor) =>
    String(valor ?? "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase();

  const ubicaciones = {
    TALLER: "Taller",
    "EXTERIOR DEL TALLER": "Exterior del taller",
    GALPON: "Galpón",
    EXHIBICION: "Exhibición",
    EXHIBIDA: "Exhibición",
  };

  const destino = ubicaciones[normalizar(ubicacion_destino)];

  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  if (!destino) {
    return res.status(400).json({
      error: "Seleccioná una ubicación válida.",
    });
  }

  let cliente;

  try {
    cliente = await pool.connect();
    await cliente.query("BEGIN");

    const equipo = await cliente.query(
      `SELECT id, interno, ubicacion_actual
       FROM equipos
       WHERE id = $1
       FOR UPDATE`,
      [equipoId]
    );

    if (equipo.rows.length === 0) {
      await cliente.query("ROLLBACK");

      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

    const origen = equipo.rows[0].ubicacion_actual?.trim() || "";

    if (!ubicaciones[normalizar(origen)]) {
      await cliente.query("ROLLBACK");

      return res.status(409).json({
        error:
          "El equipo se encuentra fuera del predio. Registrá primero su regreso.",
      });
    }

    const pendientes = await cliente.query(
      `SELECT id
       FROM movimientos_equipos
       WHERE equipo_id = $1
         AND fecha_regreso IS NULL
       LIMIT 1`,
      [equipoId]
    );

    if (pendientes.rows.length > 0) {
      await cliente.query("ROLLBACK");

      return res.status(409).json({
        error: "El equipo tiene un traslado pendiente.",
      });
    }

    if (normalizar(origen) === normalizar(destino)) {
      await cliente.query("COMMIT");

      return res.json({
        mensaje: "El equipo ya está en esa ubicación.",
        equipo_id: equipoId,
        ubicacion_actual: origen,
      });
    }

    // Movimiento interno completado en la misma fecha.
    const movimiento = await cliente.query(
      `INSERT INTO movimientos_equipos (
         equipo_id,
         ubicacion_origen,
         ubicacion_destino,
         motivo,
         fecha_salida,
         fecha_regreso
       )
       VALUES ($1, $2, $3, $4, CURRENT_DATE, CURRENT_DATE)
       RETURNING *`,
      [
        equipoId,
        origen,
        destino,
        "Reubicación interna",
      ]
    );

    const actualizado = await cliente.query(
      `UPDATE equipos
       SET ubicacion_actual = $1
       WHERE id = $2
       RETURNING id, interno, ubicacion_actual`,
      [destino, equipoId]
    );

    await cliente.query("COMMIT");

    res.json({
      mensaje: "Ubicación actualizada correctamente.",
      equipo: actualizado.rows[0],
      movimiento: movimiento.rows[0],
    });

  } catch (error) {
    if (cliente) {
      await cliente.query("ROLLBACK").catch(console.error);
    }

    console.error("Error al cambiar ubicación:", error);

    res.status(500).json({
      error: "No se pudo cambiar la ubicación.",
    });
  } finally {
    if (cliente) cliente.release();
  }
});


/* ============================================
   REGRESO DE EQUIPO AL PREDIO DEL TALLER
============================================ */

app.patch("/equipos/id/:equipoId/regreso", async (req, res) => {
  const equipoId = Number(req.params.equipoId);

  const {
    fecha_regreso,
    ubicacion_destino = "Taller",
  } = req.body;

  const destinosValidos = [
    "Taller",
    "Exterior del taller",
    "Galpón",
    "Exhibición",
  ];

  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  if (!destinosValidos.includes(ubicacion_destino)) {
    return res.status(400).json({
      error: "Ubicación de regreso inválida.",
    });
  }

  if (
    typeof fecha_regreso !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(fecha_regreso)
  ) {
    return res.status(400).json({
      error: "Ingresá una fecha de regreso válida.",
    });
  }

  const fechaValidada = new Date(
    `${fecha_regreso}T00:00:00Z`
  );

  if (
    Number.isNaN(fechaValidada.getTime()) ||
    fechaValidada.toISOString().slice(0, 10) !== fecha_regreso
  ) {
    return res.status(400).json({
      error: "La fecha de regreso no existe.",
    });
  }

  let cliente;

  try {
    cliente = await pool.connect();
    await cliente.query("BEGIN");

    // Identificar y bloquear el equipo
    const equipo = await cliente.query(
      `
      SELECT id, interno, ubicacion_actual
      FROM equipos
      WHERE id = $1
      FOR UPDATE
      `,
      [equipoId]
    );

    if (equipo.rows.length === 0) {
      await cliente.query("ROLLBACK");

      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

    // Buscar el movimiento que todavía no tiene regreso
    const pendiente = await cliente.query(
      `
      SELECT
        id,
        ubicacion_destino,
        fecha_salida::text AS fecha_salida
      FROM movimientos_equipos
      WHERE equipo_id = $1
        AND fecha_regreso IS NULL
      ORDER BY fecha_salida DESC, id DESC
      LIMIT 1
      FOR UPDATE
      `,
      [equipoId]
    );

    if (pendiente.rows.length === 0) {
      await cliente.query("ROLLBACK");

      return res.status(409).json({
        error: "El equipo no tiene un traslado pendiente.",
      });
    }

    const movimiento = pendiente.rows[0];

    // Evitar un regreso anterior a la salida
    if (fecha_regreso < movimiento.fecha_salida) {
      await cliente.query("ROLLBACK");

      return res.status(400).json({
        error:
          "La fecha de regreso no puede ser anterior a la salida.",
      });
    }

    const normalizar = (valor) =>
      String(valor ?? "")
        .trim()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase();

    // Comprobar que la ubicación actual coincida
    // con el destino del movimiento abierto.
    if (
      normalizar(equipo.rows[0].ubicacion_actual) !==
      normalizar(movimiento.ubicacion_destino)
    ) {
      await cliente.query("ROLLBACK");

      return res.status(409).json({
        error:
          "La ubicación actual no coincide con el traslado pendiente.",
      });
    }

    // Cerrar el movimiento histórico
    const movimientoCerrado = await cliente.query(
      `
      UPDATE movimientos_equipos
      SET fecha_regreso = $1
      WHERE id = $2
      RETURNING *
      `,
      [fecha_regreso, movimiento.id]
    );

    // Actualizar la ubicación física
    const equipoActualizado = await cliente.query(
      `
      UPDATE equipos
      SET ubicacion_actual = $1
      WHERE id = $2
      RETURNING id, interno, ubicacion_actual
      `,
      [ubicacion_destino, equipoId]
    );

    await cliente.query("COMMIT");

    return res.json({
      mensaje: "Regreso registrado correctamente.",
      equipo: equipoActualizado.rows[0],
      movimiento: movimientoCerrado.rows[0],
    });

  } catch (error) {
    if (cliente) {
      await cliente.query("ROLLBACK").catch(console.error);
    }

    console.error("Error al registrar regreso:", error);

    return res.status(500).json({
      error: "No se pudo registrar el regreso.",
    });

  } finally {
    if (cliente) cliente.release();
  }
});


/* ============================================
   MOVIMIENTOS PENDIENTES DE REGRESO
============================================ */

app.get("/movimientos-equipos/pendientes", async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT
        m.id AS movimiento_id,
        m.equipo_id,
        m.ubicacion_origen,
        m.ubicacion_destino,
        m.fecha_salida::text AS fecha_salida,
        m.motivo,
        e.interno,
        e.tipo,
        e.marca,
        e.modelo,
        e.ubicacion_actual
      FROM movimientos_equipos m
      JOIN equipos e
        ON e.id = m.equipo_id
      WHERE m.fecha_regreso IS NULL
      ORDER BY m.fecha_salida DESC, m.id DESC
    `);

    res.json(resultado.rows);
  } catch (error) {
    console.error("Error al consultar movimientos:", error);

    res.status(500).json({
      error: "No se pudieron consultar los traslados pendientes.",
    });
  }
});


/* ============================================
   EQUIPOS SIN UBICACIÓN ASIGNADA
============================================ */

app.get("/relevamientos/taller/equipos-disponibles", async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT
        e.id,
        e.interno,
        e.tipo,
        e.marca,
        e.modelo,
        e.grupo_numeracion,
        e.ubicacion_actual

      FROM equipos e

      WHERE NOT (${enPredioSQL})

      -- No mostrar equipos con contrato activo
      AND NOT EXISTS (
        SELECT 1
        FROM contratos_equipos c
        WHERE c.equipo_id = e.id
          AND c.activo = TRUE
      )

      -- No mostrar equipos con traslado pendiente
      AND NOT EXISTS (
        SELECT 1
        FROM movimientos_equipos m
        WHERE m.equipo_id = e.id
          AND m.fecha_regreso IS NULL
      )

      ORDER BY
        CASE
          WHEN TRIM(COALESCE(e.interno, '')) ~ '^[0-9]+$'
          THEN TRIM(e.interno)::INTEGER
        END NULLS LAST,
        e.interno,
        e.id
    `);

    res.json(resultado.rows);

  } catch (error) {
    console.error("Error al consultar equipos disponibles:", error);

    res.status(500).json({
      error: "No se pudieron consultar los equipos disponibles.",
    });
  }
});




/* ============================================
   REGISTRAR INGRESO INICIAL AL TALLER
============================================ */

app.post("/relevamientos/taller/ingresos", async (req, res) => {
  const equipoId = Number(req.body.equipo_id);

  const {
    fecha_ingreso,
    observaciones = "",
  } = req.body;

  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    return res.status(400).json({
      error: "ID de equipo inválido.",
    });
  }

  if (
    typeof fecha_ingreso !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(fecha_ingreso)
  ) {
    return res.status(400).json({
      error: "Ingresá una fecha de ingreso válida.",
    });
  }

  const fechaValidada = new Date(
    `${fecha_ingreso}T00:00:00Z`
  );

  if (
    Number.isNaN(fechaValidada.getTime()) ||
    fechaValidada.toISOString().slice(0, 10) !== fecha_ingreso
  ) {
    return res.status(400).json({
      error: "La fecha de ingreso no existe.",
    });
  }

  if (typeof observaciones !== "string") {
    return res.status(400).json({
      error: "Las observaciones no son válidas.",
    });
  }

  let cliente;

  try {
    cliente = await pool.connect();
    await cliente.query("BEGIN");

    const equipo = await cliente.query(
      `
      SELECT id, interno, ubicacion_actual, ${enPredioSQL} AS en_predio
      FROM equipos
      WHERE id = $1
      FOR UPDATE
      `,
      [equipoId]
    );

    if (equipo.rows.length === 0) {
      await cliente.query("ROLLBACK");

      return res.status(404).json({
        error: "Equipo no encontrado.",
      });
    }

    // Solo incorporar equipos sin ubicación.
    const ubicacionActual =
      equipo.rows[0].ubicacion_actual?.trim() || "";

    if (equipo.rows[0].en_predio) {
      await cliente.query("ROLLBACK");

      return res.status(409).json({
        error:
          "El equipo ya está en el predio del Taller.",
      });
    }


    // Verificar que el equipo no tenga un contrato activo
    const contratoActivo = await cliente.query(
      `
      SELECT id
      FROM contratos_equipos
      WHERE equipo_id = $1
        AND activo = TRUE
      LIMIT 1
      `,
      [equipoId]
    );

    if (contratoActivo.rows.length > 0) {
      await cliente.query("ROLLBACK");

      return res.status(409).json({
        error:
          "Este equipo tiene un contrato activo. No puede incorporarse directamente al Taller.",
      });
    }

    // Evitar alterar equipos con un traslado abierto.
    const pendientes = await cliente.query(
      `
      SELECT id
      FROM movimientos_equipos
      WHERE equipo_id = $1
        AND fecha_regreso IS NULL
      LIMIT 1
      `,
      [equipoId]
    );

    if (pendientes.rows.length > 0) {
      await cliente.query("ROLLBACK");

      return res.status(409).json({
        error:
          "El equipo tiene un traslado pendiente. Registrá su regreso.",
      });
    }

    // Registrar el ingreso como movimiento completado.
    const movimiento = await cliente.query(
      `
      INSERT INTO movimientos_equipos (
        equipo_id,
        ubicacion_origen,
        ubicacion_destino,
        motivo,
        fecha_salida,
        fecha_regreso,
        observaciones
      )
      VALUES ($1, $2, $3, $4, $5, $5, $6)
      RETURNING *
      `,
      [
        equipoId,
        ubicacionActual || "Sin ubicación asignada",
        "Taller",
        ubicacionActual ? "Ingreso al Taller" : "Ingreso inicial al Taller",
        fecha_ingreso,
        observaciones.trim() || null,
      ]
    );

    // Actualizar ubicación del inventario.
    const actualizado = await cliente.query(
      `
      UPDATE equipos
      SET ubicacion_actual = 'Taller'
      WHERE id = $1
      RETURNING *
      `,
      [equipoId]
    );

    await cliente.query("COMMIT");

    return res.status(201).json({
      mensaje: "Equipo incorporado al Taller correctamente.",
      equipo: actualizado.rows[0],
      movimiento: movimiento.rows[0],
    });

  } catch (error) {
    if (cliente) {
      await cliente.query("ROLLBACK").catch(console.error);
    }

    console.error("Error al incorporar equipo:", error);

    return res.status(500).json({
      error: "No se pudo incorporar el equipo al Taller.",
    });

  } finally {
    if (cliente) cliente.release();
  }
  
});


/* ============================================
   REPORTE GENERAL DEL RELEVAMIENTO SEMANAL
============================================ */

app.get(
  "/relevamientos/semanales/:semanaId/reporte",
  async (req, res) => {
    const semanaId = Number(req.params.semanaId);

    if (!Number.isSafeInteger(semanaId) || semanaId <= 0) {
      return res.status(400).json({
        error: "ID de semana inválido.",
      });
    }

    try {
      // Comprobar que la semana existe
      const semana = await pool.query(
        `
        SELECT
          id,
          fecha_semana::text AS fecha_semana
        FROM relevamientos_semanales
        WHERE id = $1
        `,
        [semanaId]
      );

      if (semana.rows.length === 0) {
        return res.status(404).json({
          error: "No se encontró la semana seleccionada.",
        });
      }

      const resultado = await pool.query(
        `
        WITH semana AS (
          SELECT
            id,
            fecha_semana::date AS inicio,
            LEAST(
              fecha_semana::date + 6,
              CURRENT_DATE
            ) AS fecha_corte
          FROM relevamientos_semanales
          WHERE id = $1
        )

        SELECT
          e.id AS equipo_id,
          e.interno,
          e.tipo,
          e.marca,
          e.modelo,

          r.estado,
          r.observacion,
          r.ubicacion_registrada,

          mov.ubicacion_destino AS destino_externo,
          mov.fecha_salida::text AS fecha_salida,
          mov.fecha_regreso::text AS fecha_regreso,

          CASE
            -- Equipo fuera del predio al cierre consultado
            WHEN mov.id IS NOT NULL
              AND (
                mov.fecha_regreso IS NULL
                OR mov.fecha_regreso > s.fecha_corte
              )
            THEN
              'En ' || mov.ubicacion_destino
              || ' ('
              || TO_CHAR(mov.fecha_salida, 'DD/MM/YY')
              || ')'

            -- Tiene un control semanal guardado
            WHEN r.estado IS NOT NULL
              AND TRIM(r.estado) <> ''
            THEN
              REPLACE(r.estado, '_', ' ')

            -- Regresó durante la semana
            WHEN mov.fecha_regreso
              BETWEEN s.inicio AND s.fecha_corte
            THEN
              'Regresó de ' || mov.ubicacion_destino
              || ' ('
              || TO_CHAR(mov.fecha_regreso, 'DD/MM/YY')
              || ')'

            ELSE 'Sin control'
          END AS resumen

        FROM semana s
        CROSS JOIN equipos e

        LEFT JOIN relevamientos_detalle r
          ON r.relevamiento_id = s.id
          AND r.equipo_id = e.id

        -- Movimiento más reciente que afectó la semana
        LEFT JOIN LATERAL (
          SELECT
            m.id,
            m.ubicacion_destino,
            m.fecha_salida,
            m.fecha_regreso
          FROM movimientos_equipos m
          WHERE m.equipo_id = e.id
            AND m.fecha_salida <= s.fecha_corte
            AND (
              m.fecha_regreso IS NULL
              OR m.fecha_regreso >= s.inicio
            )
          ORDER BY
            m.fecha_salida DESC,
            m.id DESC
          LIMIT 1
        ) mov ON TRUE

        WHERE
          -- Equipos con control durante esa semana
          r.equipo_id IS NOT NULL

          -- Equipos con movimientos en esa semana
          OR mov.id IS NOT NULL

          -- Equipos actualmente dentro del predio,
          -- solo para la semana en curso
          OR (
            s.inicio = (
              CURRENT_DATE
              - (EXTRACT(ISODOW FROM CURRENT_DATE)::int - 1)
            )

            AND UPPER(
              TRIM(COALESCE(e.ubicacion_actual, ''))
            ) IN (
              'TALLER',
              'EXTERIOR DEL TALLER',
              'GALPÓN',
              'GALPON',
              'EXHIBICIÓN',
              'EXHIBICION',
              'EXHIBIDA'
            )
          )

        ORDER BY
          CASE
            WHEN TRIM(COALESCE(e.interno, '')) ~ '^[0-9]+$'
            THEN TRIM(e.interno)::INTEGER
          END NULLS LAST,
          e.interno,
          e.id
        `,
        [semanaId]
      );

      return res.json({
        semana_id: semanaId,
        fecha_semana: semana.rows[0].fecha_semana,
        total_equipos: resultado.rows.length,
        equipos: resultado.rows,
      });

    } catch (error) {
      console.error("Error al generar reporte semanal:", error);

      return res.status(500).json({
        error: "No se pudo generar el reporte semanal.",
      });
    }
  }
);

// Agregar al final de backend/server.js, antes del app.listen.
// Reutiliza el objeto "app" (Express) y "pool" (PostgreSQL) existentes.

const ESTADOS_IMPLEMENTO = new Set([
  "DISPONIBLE", "EN_USO", "EN_REPARACION", "FUERA_DE_SERVICIO",
]);

function prepararDatosImplemento(body) {
  const campos = [
    "interno", "tipo", "marca", "modelo", "numero_serie",
    "estado", "ubicacion_actual", "observaciones",
  ];

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Los datos del implemento son inválidos." };
  }
  for (const campo of campos) {
    if (body[campo] != null && typeof body[campo] !== "string") {
      return { error: `El campo ${campo} debe ser texto.` };
    }
  }

  const texto = (campo) => String(body[campo] ?? "").trim();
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
  return { data };
}

app.get("/implementos", async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT * FROM implementos
      ORDER BY
        CASE WHEN interno ~ '^[0-9]{1,9}$' THEN interno::integer END NULLS LAST,
        interno NULLS LAST,
        id
    `);
    return res.json(resultado.rows);
  } catch (error) {
    console.error("Error al obtener implementos:", error);
    return res.status(500).json({ error: "No se pudieron consultar los implementos." });
  }
});

app.post("/implementos", async (req, res) => {
  const { data, error } = prepararDatosImplemento(req.body);
  if (error) return res.status(400).json({ error });

  try {
    const resultado = await pool.query(`
      INSERT INTO implementos
        (interno, tipo, marca, modelo, numero_serie, estado, ubicacion_actual, observaciones)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [
      data.interno, data.tipo, data.marca, data.modelo,
      data.numero_serie, data.estado, data.ubicacion_actual, data.observaciones,
    ]);
    return res.status(201).json(resultado.rows[0]);
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "Ya existe un implemento con ese interno." });
    }
    console.error("Error al crear implemento:", error);
    return res.status(500).json({ error: "No se pudo registrar el implemento." });
  }
});

app.put("/implementos/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return res.status(400).json({ error: "ID de implemento inválido." });
  }
  const { data, error } = prepararDatosImplemento(req.body);
  if (error) return res.status(400).json({ error });

  try {
    const resultado = await pool.query(`
      UPDATE implementos
      SET interno = $1,
          tipo = $2,
          marca = $3,
          modelo = $4,
          numero_serie = $5,
          estado = $6,
          ubicacion_actual = $7,
          observaciones = $8,
          actualizado_en = NOW()
      WHERE id = $9
      RETURNING *
    `, [
      data.interno, data.tipo, data.marca, data.modelo,
      data.numero_serie, data.estado, data.ubicacion_actual, data.observaciones, id,
    ]);
    if (!resultado.rows.length) {
      return res.status(404).json({ error: "Implemento no encontrado." });
    }
    return res.json(resultado.rows[0]);
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "Ya existe un implemento con ese interno." });
    }
    console.error("Error al actualizar implemento:", error);
    return res.status(500).json({ error: "No se pudo actualizar el implemento." });
  }
});



  
app.listen(3000, () => {
  console.log("Servidor funcionando en http://localhost:3000");
});