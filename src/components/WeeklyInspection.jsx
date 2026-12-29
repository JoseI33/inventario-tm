import { useEffect, useState } from "react";
import "../weeklyInspection.css";
import WeeklyReportModal from "./WeeklyReportModal";

const API = "http://localhost:3000";

const ESTADOS = [
  ["LISTO", "Listo"],
  ["ALISTAR", "Para alistar"],
  ["REPARANDO", "Reparando"],
  ["PAUSADO", "Pausado"],
  ["EN_CONTROL", "En control"],
  ["ESPERA_REPUESTO", "Esperando repuesto"],
  ["EXHIBICION", "Exhibición"],
  ["OTRO", "Otro"],
];

function lunesActual() {
  const fecha = new Date();
  const dias = (fecha.getDay() + 6) % 7;
  fecha.setDate(fecha.getDate() - dias);

  const anio = fecha.getFullYear();
  const mes = String(fecha.getMonth() + 1).padStart(2, "0");
  const dia = String(fecha.getDate()).padStart(2, "0");

  return `${anio}-${mes}-${dia}`;
}

async function consultar(url, opciones) {
  const response = await fetch(url, opciones);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || "Error al consultar el servidor.");
  }

  return data;
}

export default function WeeklyInspection({ onVolver }) {
  const [equipos, setEquipos] = useState([]);
  const [fechaSemana, setFechaSemana] = useState(lunesActual);
  const [semanaId, setSemanaId] = useState(null);
  const [mostrarReporte, setMostrarReporte] = useState(false);

  const [registros, setRegistros] = useState({});
  const [formularios, setFormularios] = useState({});

  const [busqueda, setBusqueda] = useState("");
  const [cargando, setCargando] = useState(false);
  const [guardandoId, setGuardandoId] = useState(null);
  const [mensaje, setMensaje] = useState("");
  const [error, setError] = useState("");


const [equipoSalida, setEquipoSalida] = useState(null);

const [datosSalida, setDatosSalida] = useState({
  ubicacion_destino: "",
  otro_destino: "",
  fecha_salida: "",
  motivo: "",
  observaciones: "",
});

const [registrandoSalida, setRegistrandoSalida] = useState(false);

const [ubicacionesEditadas, setUbicacionesEditadas] = useState({});
const [guardandoUbicacionId, setGuardandoUbicacionId] = useState(null);


const [mostrarRegresos, setMostrarRegresos] = useState(false);
const [trasladosPendientes, setTrasladosPendientes] = useState([]);
const [equipoRegresoId, setEquipoRegresoId] = useState("");
const [fechaRegreso, setFechaRegreso] = useState("");
const [ubicacionRegreso, setUbicacionRegreso] = useState("Taller");
const [cargandoRegresos, setCargandoRegresos] = useState(false);
const [guardandoRegreso, setGuardandoRegreso] = useState(false);

const [mostrarIngresos, setMostrarIngresos] = useState(false);
const [equiposDisponibles, setEquiposDisponibles] = useState([]);
const [busquedaIngreso, setBusquedaIngreso] = useState("");
const [equipoIngresoId, setEquipoIngresoId] = useState("");
const [fechaIngreso, setFechaIngreso] = useState("");
const [observacionesIngreso, setObservacionesIngreso] = useState("");
const [cargandoIngresos, setCargandoIngresos] = useState(false);
const [guardandoIngreso, setGuardandoIngreso] = useState(false);



  useEffect(() => {
    let activo = true;

    consultar(`${API}/relevamientos/taller/equipos`)
      .then((data) => {
        if (activo) setEquipos(data);
      })
      .catch((err) => {
        if (activo) setError(err.message);
      });

    return () => {
      activo = false;
    };
  }, []);

  const abrirSemana = async () => {
    setError("");
    setMensaje("");

    if (!fechaSemana || new Date(`${fechaSemana}T12:00:00`).getDay() !== 1) {
      setError("Seleccioná una fecha que corresponda a un lunes.");
      return;
    }

    setCargando(true);

    try {
      const semana = await consultar(`${API}/relevamientos/semanales`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fecha_semana: fechaSemana }),
      });

      
      const [listaEquipos, detalles] = await Promise.all([
        consultar(`${API}/relevamientos/taller/equipos`),
        consultar(`${API}/relevamientos/semanales/${semana.id}/detalles`),
      ]);

      const guardados = {};
      const borradores = {};
      for (const equipo of listaEquipos) {
        borradores[equipo.id] = {
          estado: "", observacion: "", responsable: "", prioridad: "MEDIA",
        };
      }
      for (const item of detalles) {
        guardados[item.equipo_id] = item;
        borradores[item.equipo_id] = {
          estado: item.estado,
          observacion: item.observacion ?? "",
          responsable: item.responsable ?? "",
          prioridad: item.prioridad ?? "MEDIA",
        };
      }

      setEquipos(listaEquipos);
      setRegistros(guardados);
      setFormularios(borradores);
      setSemanaId(semana.id);

      setMensaje("✓ Relevamiento semanal abierto correctamente.");
    } catch (err) {
      setError(err.message);
    } finally {
      setCargando(false);
    }
  };

  const modificarCampo = (equipoId, campo, valor) => {
    setFormularios((actual) => ({
      ...actual,
      [equipoId]: {
        estado: "",
        observacion: "",
        responsable: "",
        prioridad: "MEDIA",
        ...actual[equipoId],
        [campo]: valor,
      },
    }));
  };

  const guardarControl = async (equipo) => {
    const formulario = formularios[equipo.id];

    if (!semanaId || !formulario?.estado) {
      setError("Seleccioná un estado antes de guardar.");
      return;
    }

    setGuardandoId(equipo.id);
    setError("");
    setMensaje("");

    try {
      const resultado = await consultar(
        `${API}/relevamientos/semanales/${semanaId}/equipos/${equipo.id}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(formulario),
        },
      );

      setRegistros((actual) => ({
        ...actual,
        [equipo.id]: resultado.registro,
      }));

      setMensaje(`✓ Control del interno ${equipo.interno} guardado.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setGuardandoId(null);
    }
  };


const guardarUbicacionInterna = async (equipo) => {
  const equipoId = Number(equipo.id);

  const ubicacionDestino =
    ubicacionesEditadas[equipoId] ??
    equipo.ubicacion_actual ??
    "";

  if (!Number.isSafeInteger(equipoId) || equipoId <= 0) {
    setError("El equipo no tiene un ID válido.");
    return;
  }

  if (!ubicacionDestino) {
    setError("Seleccioná una ubicación.");
    return;
  }

  setGuardandoUbicacionId(equipoId);
  setError("");
  setMensaje("");

  try {
    const response = await fetch(
      `${API}/equipos/id/${equipoId}/ubicacion-interna`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ubicacion_destino: ubicacionDestino,
        }),
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        data.error || "No se pudo actualizar la ubicación."
      );
    }

    const ubicacionGuardada =
      data.equipo?.ubicacion_actual ??
      data.ubicacion_actual ??
      ubicacionDestino;

    // Actualizar solamente la tarjeta del equipo.
    // No hace falta recargar la página.
    setEquipos((actuales) =>
      actuales.map((item) =>
        Number(item.id) === equipoId
          ? {
              ...item,
              ubicacion_actual: ubicacionGuardada,
            }
          : item
      )
    );

    // Limpiar la selección temporal.
    setUbicacionesEditadas((actuales) => {
      const nuevas = { ...actuales };
      delete nuevas[equipoId];
      return nuevas;
    });

    setMensaje(
      `Interno ${equipo.interno || "Sin interno"}: ubicación actualizada a ${ubicacionGuardada}.`
    );

  } catch (error) {
    console.error("Error al actualizar ubicación:", error);

    setError(
      error.message || "Error al guardar la ubicación."
    );

  } finally {
    setGuardandoUbicacionId(null);
  }
};



const confirmarSalidaFinca = async () => {
  if (!equipoSalida?.id) {
    setError("Seleccioná un equipo válido.");
    return;
  }

  if (
    !datosSalida.ubicacion_destino ||
    !datosSalida.fecha_salida
  ) {
    setError("Seleccioná una finca y la fecha de salida.");
    return;
  }

  setRegistrandoSalida(true);
  setError("");
  setMensaje("");

  try {
   
const esCastillo =
  datosSalida.ubicacion_destino === "Castillo";

const urlSalida = esCastillo
  ? `${API}/equipos/${equipoSalida.id}/salida-castillo`
  : `${API}/equipos/id/${equipoSalida.id}/salida`;

const datosEnviar = esCastillo
  ? {
      fecha_salida: datosSalida.fecha_salida,
      motivo: datosSalida.motivo,
      observaciones: datosSalida.observaciones,
    }
  : datosSalida;

const resultado = await consultar(urlSalida, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
  },
  body: JSON.stringify(datosEnviar),
});



    // Retirar del listado actual del taller.
    // No eliminar los registros históricos.
    setEquipos((actuales) =>
      actuales.filter(
        (equipo) => equipo.id !== equipoSalida.id
      )
    );

    setMensaje(
      resultado.mensaje || "Salida registrada correctamente."
    );

    setEquipoSalida(null);

    setDatosSalida({
      ubicacion_destino: "",
      otro_destino: "",
      fecha_salida: "",
      motivo: "",
      observaciones: "",
    });

  } catch (error) {
    console.error("Error al registrar salida:", error);

    setError(
      error.message || "No se pudo registrar la salida."
    );
  } finally {
    setRegistrandoSalida(false);
  }
};

const abrirPanelRegresos = async () => {
  if (mostrarRegresos) {
    setMostrarRegresos(false);
    return;
  }

  setMostrarRegresos(true);
  setCargandoRegresos(true);
  setError("");

  try {
    const datos = await consultar(
      `${API}/movimientos-equipos/pendientes`
    );

    setTrasladosPendientes(
      Array.isArray(datos) ? datos : []
    );
  } catch (error) {
    console.error("Error al cargar traslados:", error);
    setError("No se pudieron cargar los traslados pendientes.");
  } finally {
    setCargandoRegresos(false);
  }
};


const confirmarRegresoEquipo = async () => {
  const movimiento = trasladosPendientes.find(
    (item) =>
      Number(item.equipo_id) === Number(equipoRegresoId)
  );

  if (!movimiento || !fechaRegreso) {
    setError("Seleccioná un equipo y la fecha de regreso.");
    return;
  }

  setGuardandoRegreso(true);
  setError("");
  setMensaje("");

  try {
    const resultado = await consultar(
      `${API}/equipos/id/${movimiento.equipo_id}/regreso`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fecha_regreso: fechaRegreso,
          ubicacion_destino: ubicacionRegreso,
        }),
      }
    );

    // Retirar el movimiento de la lista de pendientes
    setTrasladosPendientes((actuales) =>
      actuales.filter(
        (item) =>
          item.movimiento_id !== movimiento.movimiento_id
      )
    );

    setEquipoRegresoId("");
    setFechaRegreso("");
    setUbicacionRegreso("Taller");

    // Volver a consultar los equipos dentro del predio
    try {
      const equiposActualizados = await consultar(
        `${API}/relevamientos/taller/equipos`
      );

      setEquipos(equiposActualizados);

      // Inicializar formulario si el equipo todavía no tiene uno
      setFormularios((actuales) => {
        const nuevos = { ...actuales };

        if (!nuevos[movimiento.equipo_id]) {
          nuevos[movimiento.equipo_id] = {
            estado: "",
            observacion: "",
            prioridad: "MEDIA",
            responsable: "",
          };
        }

        return nuevos;
      });

      setMensaje(
        resultado.mensaje ||
        "El equipo regresó correctamente al predio."
      );

    } catch (error) {
      console.error("Error al refrescar equipos:", error);

      setMensaje(
        "Regreso registrado correctamente. Actualizá el listado para visualizar el equipo."
      );
    }

  } catch (error) {
    console.error("Error al registrar regreso:", error);

    setError(
      error.message || "No se pudo registrar el regreso."
    );

  } finally {
    setGuardandoRegreso(false);
  }
};


  const equiposFiltrados = equipos.filter((equipo) => {
    const texto = [equipo.interno, equipo.tipo, equipo.marca, equipo.modelo]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return texto.includes(busqueda.trim().toLowerCase());
  });

  const estaRevisado = (id) => {
    const registro = registros[id];
    if (!registro || registro.estado !== formularios[id]?.estado) return false;
    if (registro.origen_control === "HEREDADO") return registro.estado === "LISTO";
    return registro.origen_control !== "PENDIENTE";
  };

  const revisados = equipos.filter((equipo) => estaRevisado(equipo.id)).length;

  const listos = equipos.filter(
    (equipo) => registros[equipo.id]?.estado === "LISTO",
  ).length;

  const reparando = equipos.filter(
    (equipo) => registros[equipo.id]?.estado === "REPARANDO",
  ).length;


const abrirPanelIngresos = async () => {
  if (mostrarIngresos) {
    setMostrarIngresos(false);
    return;
  }

  setMostrarIngresos(true);
  setEquipoIngresoId("");
  setBusquedaIngreso(busqueda.trim());
  setCargandoIngresos(true);
  setError("");

  try {
    const datos = await consultar(
      `${API}/relevamientos/taller/equipos-disponibles`
    );

    setEquiposDisponibles(
      Array.isArray(datos) ? datos : []
    );

  } catch (error) {
    console.error("Error al consultar equipos:", error);

    setError(
      error.message || "No se pudieron cargar los equipos disponibles."
    );

  } finally {
    setCargandoIngresos(false);
  }
};


const confirmarIngresoEquipo = async () => {
  const id = Number(equipoIngresoId);

  if (!Number.isSafeInteger(id) || id <= 0 || !fechaIngreso) {
    setError("Seleccioná un equipo y una fecha de ingreso.");
    return;
  }

  setGuardandoIngreso(true);
  setError("");
  setMensaje("");

  try {
    await consultar(
      `${API}/relevamientos/taller/ingresos`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          equipo_id: id,
          fecha_ingreso: fechaIngreso,
          observaciones: observacionesIngreso,
        }),
      }
    );

    // Recargar los equipos del relevamiento
    // sin actualizar toda la página.
    const equiposActualizados = await consultar(
      `${API}/relevamientos/taller/equipos`
    );

    // Preparar los campos del equipo incorporado.
    setFormularios((actuales) => {
      if (actuales[id]) return actuales;

      return {
        ...actuales,
        [id]: {
          estado: "",
          observacion: "",
          prioridad: "MEDIA",
          responsable: "",
        },
      };
    });

    setEquipos(equiposActualizados);

    const ingresado = equiposActualizados.find((item) => Number(item.id) === id);
    setBusqueda(ingresado?.interno?.trim() || "");

    setEquiposDisponibles((actuales) =>
      actuales.filter((item) => Number(item.id) !== id)
    );

    setEquipoIngresoId("");
    setFechaIngreso("");
    setObservacionesIngreso("");
    setBusquedaIngreso("");

    setMensaje(
      "Equipo incorporado al Taller. Ya podés realizar su control semanal."
    );

  } catch (error) {
    console.error("Error al registrar ingreso:", error);

    setError(
      error.message || "No se pudo registrar el ingreso."
    );

  } finally {
    setGuardandoIngreso(false);
  }
};


  return (
    <main className="panel panel-tabla relevamiento-panel">
      <button className="volver" onClick={onVolver}>
        ← Volver
      </button>

      <div className="weekly-header">
        <div className="weekly-header-info">
          <span className="weekly-header-icon">📝</span>

          <div>
            <span className="weekly-header-label">CONTROL DE TALLER</span>
            <h2>Relevamiento semanal</h2>
            <p>Seguimiento de equipos en taller y novedades de la semana</p>
          </div>
        </div>
      </div>

      <div className="relevamiento-resumen">
        <div>
          <span>EN TALLER</span>
          <strong>{equipos.length}</strong>
        </div>
        <div>
          <span>REVISADOS</span>
          <strong>{revisados}</strong>
        </div>
        <div>
          <span>PENDIENTES</span>
          <strong>{equipos.length - revisados}</strong>
        </div>
        <div>
          <span>LISTOS</span>
          <strong>{listos}</strong>
        </div>
        <div>
          <span>REPARANDO</span>
          <strong>{reparando}</strong>
        </div>
      </div>

      <section className="relevamiento-seccion">
        <h3>Control del lunes</h3>

        
<div className="weekly-toolbar">
  <div className="weekly-open-box">
    <label>
      Semana de relevamiento

      <input
        type="date"
        value={fechaSemana}
        onChange={(e) => {
          setFechaSemana(e.target.value);
          setSemanaId(null);
          setRegistros({});
          setFormularios({});
          setMensaje("");
          setMostrarReporte(false);
        }}
      />
    </label>

    <button
      type="button"
      onClick={abrirSemana}
      disabled={cargando}
    >
      {cargando ? "Cargando..." : "Abrir semana"}
    </button>

    <button
  type="button"
  className="weekly-reporte-btn"
  onClick={() => setMostrarReporte(true)}
  disabled={!semanaId || cargando}
>
  📋 Reporte
</button>
  </div>
</div>


{/* ACCIONES DEL TALLER */}
<div className="weekly-acciones">
  <button
    type="button"
    className="weekly-regresos-toggle"
    onClick={abrirPanelRegresos}
    disabled={cargandoRegresos || guardandoRegreso}
  >
    {mostrarRegresos
      ? "Cerrar regresos"
      : "Registrar regreso"}
  </button>

  <button
    type="button"
    className="weekly-ingresos-toggle"
    onClick={abrirPanelIngresos}
    disabled={cargandoIngresos || guardandoIngreso}
  >
    {mostrarIngresos
      ? "Cerrar ingresos"
      : "Agregar equipo al Taller"}
  </button>
</div>


{mostrarReporte && semanaId && (
  <WeeklyReportModal
    semanaId={semanaId}
    onCerrar={() => setMostrarReporte(false)}
  />
)}

{/* REGISTRO DE REGRESOS AL TALLER */}
<div className="weekly-regresos">
   {mostrarRegresos && (
    <div className="weekly-regresos-panel">
      <h3>Regreso de maquinaria al Taller</h3>

      {cargandoRegresos ? (
        <p>Cargando traslados pendientes...</p>
      ) : trasladosPendientes.length === 0 ? (
        <p>No hay traslados pendientes de regreso.</p>
      ) : (
        <>
          <div className="weekly-regresos-grid">
            <label>
              Equipo pendiente de regreso
              <select
                value={equipoRegresoId}
                onChange={(e) =>
                  setEquipoRegresoId(e.target.value)
                }
              >
                <option value="">Seleccionar equipo</option>

                {trasladosPendientes.map((item) => (
                  <option
                    key={item.movimiento_id}
                    value={item.equipo_id}
                  >
                    Interno {item.interno || "Sin interno"}
                    {" — "}
                    {item.marca} {item.modelo}
                    {" — "}
                    {item.ubicacion_destino}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Fecha de regreso
              <input
                type="date"
                value={fechaRegreso}
                onChange={(e) =>
                  setFechaRegreso(e.target.value)
                }
              />
            </label>

            <label>
              Ubicación de ingreso
              <select
                value={ubicacionRegreso}
                onChange={(e) =>
                  setUbicacionRegreso(e.target.value)
                }
              >
                <option value="Taller">Taller</option>
                <option value="Exterior del taller">
                  Exterior del taller
                </option>
                <option value="Galpón">Galpón</option>
                <option value="Exhibición">Exhibición</option>
              </select>
            </label>
          </div>

          <button
            type="button"
            disabled={
              !equipoRegresoId ||
              !fechaRegreso ||
              guardandoRegreso
            }
            onClick={confirmarRegresoEquipo}
          >
            {guardandoRegreso
              ? "Registrando..."
              : "Confirmar regreso"}
          </button>
        </>
      )}
    </div>
  )}
</div>


{/* INCORPORAR EQUIPO EXISTENTE AL TALLER */}
<div className="weekly-ingresos">
   {mostrarIngresos && (
    <div className="weekly-ingresos-panel">
      <h3>Registrar ingreso al Taller</h3>

      <p>
        Si la máquina fue dada de baja en una finca, buscala por interno
        y usá la fecha en que llegó al taller. Solo aparecen equipos
        sin contrato activo ni traslado pendiente.
      </p>

      {cargandoIngresos ? (
        <p>Cargando equipos...</p>
      ) : (
        <>
          <div className="weekly-ingresos-grid">
            <label>
              Buscar equipo
              <input
                type="text"
                placeholder="Interno, marca o modelo"
                value={busquedaIngreso}
                onChange={(e) => {
                  setEquipoIngresoId("");
                  setBusquedaIngreso(e.target.value);
                }}
              />
            </label>

            <label>
              Equipo
              <select
                value={equipoIngresoId}
                onChange={(e) =>
                  setEquipoIngresoId(e.target.value)
                }
              >
                <option value="">Seleccionar equipo</option>

                {equiposDisponibles
                  .filter((equipo) =>
                    [
                      equipo.interno,
                      equipo.tipo,
                      equipo.marca,
                      equipo.modelo,
                    ]
                      .join(" ")
                      .toLowerCase()
                      .includes(
                        busquedaIngreso.trim().toLowerCase()
                      )
                  )
                  .map((equipo) => (
                    <option
                      key={equipo.id}
                      value={equipo.id}
                    >
                      Interno {equipo.interno || "Sin interno"}
                      {" — "}
                      {equipo.marca} {equipo.modelo}
                      {" — "}{equipo.ubicacion_actual?.trim() || "Sin ubicación"}
                      {" (ID "}
                      {equipo.id}
                      {")"}
                    </option>
                  ))}
              </select>
            </label>

            <label>
              Fecha de ingreso
              <input
                type="date"
                value={fechaIngreso}
                onChange={(e) =>
                  setFechaIngreso(e.target.value)
                }
              />
            </label>
          </div>

          <label className="weekly-ingresos-observaciones">
            Observaciones
            <textarea
              rows={2}
              placeholder="Ej: Equipo recibido para revisión"
              value={observacionesIngreso}
              onChange={(e) =>
                setObservacionesIngreso(e.target.value)
              }
            />
          </label>

          <button
            type="button"
            disabled={
              !equipoIngresoId ||
              !fechaIngreso ||
              guardandoIngreso
            }
            onClick={confirmarIngresoEquipo}
          >
            {guardandoIngreso
              ? "Registrando..."
              : "Confirmar ingreso al Taller"}
          </button>
        </>
      )}
    </div>
  )}
</div>



        {mensaje && <p className="relevamiento-exito">{mensaje}</p>}
        {error && <p className="relevamiento-error">{error}</p>}

        {semanaId && (
          <>
            <div className="relevamiento-buscador">
              <input
                type="search"
                placeholder="Buscar por interno, marca o modelo..."
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
              />
              <span>{equiposFiltrados.length} equipos</span>
              {busqueda.trim() && !equiposFiltrados.length && (
                <p>Sin coincidencias en el predio. Si el equipo llegó al Taller,
                  usá «Agregar equipo al Taller» o registrá su regreso si tiene un traslado pendiente.</p>
              )}
            </div>

            <div className="relevamiento-lista">
              {equiposFiltrados.map((equipo) => {
                const formulario = formularios[equipo.id] || {};
                const registrado = estaRevisado(equipo.id);

                return (
                  <div className="relevamiento-equipo" key={equipo.id}>
                    <div className="relevamiento-equipo-info">
                      <div>
                        <strong>
  {equipo.interno?.trim()
    ? `Interno ${equipo.interno}`
    : `${equipo.tipo || "Equipo"} — Sin interno`}
</strong>
                        <p>
                          {equipo.marca} {equipo.modelo}
                        </p>
                        <small>{equipo.tipo}</small>
                      </div>

                      <span
                        title={registrado && registros[equipo.id].origen_control === "HEREDADO"
                          ? "Listo heredado del relevamiento anterior" : undefined}
                        className={
                          registrado
                            ? "relevamiento-guardado"
                            : "relevamiento-pendiente"
                        }
                      >
                        {registrado ? "Revisado" : "Sin revisar"}
                      </span>
                    </div>

                    <div className="relevamiento-formulario">
                      <label>
                        Estado
                        <select
                          value={formulario.estado || ""}
                          onChange={(e) =>
                            modificarCampo(equipo.id, "estado", e.target.value)
                          }
                        >
                          <option value="">Seleccionar estado</option>
                          {ESTADOS.map(([codigo, nombre]) => (
                            <option key={codigo} value={codigo}>
                              {nombre}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label>
                        Prioridad
                        <select
                          value={formulario.prioridad || "MEDIA"}
                          onChange={(e) =>
                            modificarCampo(
                              equipo.id,
                              "prioridad",
                              e.target.value,
                            )
                          }
                        >
                          <option value="BAJA">Baja</option>
                          <option value="MEDIA">Media</option>
                          <option value="ALTA">Alta</option>
                        </select>
                      </label>

                      <label className="relevamiento-campo-amplio">
                        Observación
                        <input
                          type="text"
                          placeholder="Trabajo pendiente o novedades..."
                          value={formulario.observacion || ""}
                          onChange={(e) =>
                            modificarCampo(
                              equipo.id,
                              "observacion",
                              e.target.value,
                            )
                          }
                        />
                      </label>


{/* UBICACIÓN FÍSICA DEL EQUIPO */}
<div className="relevamiento-ubicacion">
  <label>
    Ubicación física
    <select
      value={
        ubicacionesEditadas[equipo.id] ??
        equipo.ubicacion_actual ??
        ""
      }
      disabled={guardandoUbicacionId !== null}
      onChange={(e) =>
        setUbicacionesEditadas((actuales) => ({
          ...actuales,
          [equipo.id]: e.target.value,
        }))
      }
    >
      <option value="" disabled>
        Sin ubicación asignada
      </option>
      <option value="Taller">Taller</option>
      <option value="Exterior del taller">
        Exterior del taller
      </option>
      <option value="Galpón">Galpón</option>
      <option value="Exhibición">Exhibición</option>
    </select>
  </label>

  <button
    type="button"
    className="relevamiento-ubicacion-guardar"
    disabled={
      guardandoUbicacionId !== null ||
      !(
        ubicacionesEditadas[equipo.id] ??
        equipo.ubicacion_actual
      ) ||
      (
        ubicacionesEditadas[equipo.id] ??
        equipo.ubicacion_actual
      ) === equipo.ubicacion_actual
    }
    onClick={() => guardarUbicacionInterna(equipo)}
  >
    {guardandoUbicacionId === equipo.id
      ? "Guardando..."
      : "Guardar ubicación"}
  </button>
</div>


                      
<div className="relevamiento-footer">
  <label>
    Responsable
    <input
      type="text"
      placeholder="Mecánico responsable"
      value={formulario.responsable || ""}
      onChange={(e) =>
        modificarCampo(
          equipo.id,
          "responsable",
          e.target.value,
        )
      }
    />
  </label>

  <button
    type="button"
    disabled={!formulario.estado || guardandoId !== null}
    onClick={() => guardarControl(equipo)}
  >
    {guardandoId === equipo.id
      ? "Guardando..."
      : registrado
        ? "Actualizar control"
        : "Guardar control"}
  </button>
</div>

{/* SALIDA DEL EQUIPO A FINCA */}
<div className="relevamiento-salida">
  <button
    type="button"
    className="relevamiento-salida-toggle"
    disabled={registrandoSalida || guardandoId !== null}
    onClick={() => {
      setEquipoSalida(equipo);

      setDatosSalida({
        ubicacion_destino: "",
        fecha_salida: "",
        motivo: "",
        observaciones: "",
      });

      setError("");
      setMensaje("");
    }}
  >
    Registrar salida
  </button>

  {equipoSalida?.id === equipo.id && (
    <div className="relevamiento-salida-panel">
      <h4>
        Registrar traslado — Interno {equipo.interno || "Sin interno"}
      </h4>

      <div className="relevamiento-salida-grid">
        <label>
          Finca de destino
          
<select
  value={datosSalida.ubicacion_destino}
  onChange={(e) =>
    setDatosSalida((actual) => ({
      ...actual,
      ubicacion_destino: e.target.value,
      otro_destino: "",
    }))
  }
>
  <option value="">Seleccionar destino</option>
  <option value="Santa Isabel">Santa Isabel</option>
  <option value="Finca Sofia">Finca Sofía</option>
  <option value="Finca Salinas">Finca Salinas</option>
  <option value="Finca Lules">Finca Lules</option>
  <option value="Castillo">Castillo — Pintura y electricidad</option>
  <option value="Otros">Otros — Empresa / Planta</option>
</select>


{datosSalida.ubicacion_destino === "Otros" && (
  <label>
    Empresa o planta de destino
    <input
      type="text"
      placeholder="Ej: Nucete"
      value={datosSalida.otro_destino || ""}
      onChange={(e) =>
        setDatosSalida((actual) => ({
          ...actual,
          otro_destino: e.target.value,
        }))
      }
    />
  </label>
)}


        </label>

        <label>
          Fecha de salida
          <input
            type="date"
            value={datosSalida.fecha_salida}
            onChange={(e) =>
              setDatosSalida((actual) => ({
                ...actual,
                fecha_salida: e.target.value,
              }))
            }
          />
        </label>
      </div>

      <label>
        Motivo del traslado
        <input
          type="text"
          placeholder="Ej: Inicio de campaña agrícola"
          value={datosSalida.motivo}
          onChange={(e) =>
            setDatosSalida((actual) => ({
              ...actual,
              motivo: e.target.value,
            }))
          }
        />
      </label>

      <label>
        Observaciones
        <textarea
          rows={3}
          placeholder="Información adicional del traslado"
          value={datosSalida.observaciones}
          onChange={(e) =>
            setDatosSalida((actual) => ({
              ...actual,
              observaciones: e.target.value,
            }))
          }
        />
      </label>

      <div className="relevamiento-salida-acciones">
        <button
          type="button"
          disabled={registrandoSalida}
          onClick={() => setEquipoSalida(null)}
        >
          Cancelar
        </button>

        <button
          type="button"
          disabled={registrandoSalida}
          onClick={confirmarSalidaFinca}
        >
          {registrandoSalida
            ? "Registrando..."
            : "Confirmar salida"}
        </button>
      </div>
    </div>
  )}
</div>


                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>
    </main>
  );
}
