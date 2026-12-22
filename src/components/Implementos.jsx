import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { useEffect, useMemo, useState } from "react";
import "../implementos.css";

const API = "http://localhost:3000";
const FORM_INICIAL = {
  interno: "",
  tipo: "",
  marca: "",
  modelo: "",
  numero_serie: "",
  estado: "DISPONIBLE",
  ubicacion_actual: "",
  observaciones: "",
};
const ESTADOS = [
  ["DISPONIBLE", "Disponible"],
  ["EN_USO", "En uso"],
  ["EN_REPARACION", "En reparación"],
  ["REPARADO", "Reparado"],
  ["FUERA_DE_SERVICIO", "Fuera de servicio"],
];
const etiquetaEstado = (estado) =>
  ESTADOS.find(([valor]) => valor === estado)?.[1] ?? estado;

const OPERATIVOS = ["equipo_asignado_id", "motivo_falla", "trabajo_reparacion", "fecha_reparacion"];
const normalizar = valor => String(valor ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const coincide = (item, termino) => normalizar([item.interno, item.tipo, item.marca, item.modelo].join(" ")).includes(normalizar(termino));
const fecha = valor => valor?.slice(0, 10).split("-").reverse().join("/") || "Sin fecha";
const nombre = equipo => [equipo.interno && `Int. ${equipo.interno}`, equipo.tipo, equipo.marca, equipo.modelo, `ID ${equipo.id}`].filter(Boolean).join(" · ");
const maquinaria = (mapa, id) => mapa.has(id) ? nombre(mapa.get(id)) : id ? `Maquinaria ID ${id}` : "Sin maquinaria vinculada";
const heredado = item => item?.id === 3 && item.interno === "04" && item.estado === "EN_USO" && !item.equipo_asignado_id;

async function consultar(ruta, opciones) {
  const respuesta = await fetch(API + "/implementos" + ruta, opciones);
  const datos = await respuesta.json();
  if (!respuesta.ok) throw new Error(datos.error || "No se pudo completar la operación.");
  return datos;
}

async function detectarFase(lista, signal) {
  if (lista.length) return OPERATIVOS.every(c => Object.hasOwn(lista[0], c));
  // Con inventario vacío, el backend definitivo distingue Fase 1 (409) de ID inexistente (404 JSON).
  const respuesta = await fetch(API + "/implementos/1/historial", { signal });
  if (respuesta.ok) return true;
  if (respuesta.status === 409) return false;
  if (respuesta.status === 404) {
    if (!respuesta.headers.get("content-type")?.includes("application/json")) return false;
    return (await respuesta.json()).error === "Implemento no encontrado.";
  }
  throw new Error("No se pudo identificar la fase del inventario.");
}

function preparar(form, original, fase2) {
  if (!form.tipo.trim()) throw new Error("Ingresá el tipo de implemento.");
  const datos = Object.fromEntries(Object.keys(FORM_INICIAL).map(c => [c, form[c]]));
  if (!fase2) return datos;
  const reparado = form.estado === "REPARADO";
  const enTaller = reparado || form.estado === "EN_REPARACION";
  const equipo = form.estado === "EN_USO" ? Number(form.equipo_asignado_id) : null;
  if (form.estado === "EN_USO" && !equipo) {
    if (!heredado(original)) throw new Error("Seleccioná la maquinaria vinculada.");
    if (Object.keys(datos).some(c => c !== "observaciones" && datos[c] !== (original[c] ?? ""))) {
      throw new Error("Para modificar otros datos del interno 04, vinculá una maquinaria o cambiá el estado.");
    }
    if (form.observaciones.trim() === (original.observaciones ?? "").trim()) {
      throw new Error("Modificá las observaciones o seleccioná una maquinaria.");
    }
    return { observaciones: form.observaciones };
  }
  if (enTaller && !form.motivo_falla.trim()) throw new Error("Ingresá el motivo de falla.");
  if (reparado && !form.trabajo_reparacion.trim()) throw new Error("Detallá el trabajo realizado.");
  if (reparado && !form.fecha_reparacion) throw new Error("Ingresá la fecha real de reparación.");
  return {
    ...datos, equipo_asignado_id: equipo,
    motivo_falla: enTaller ? form.motivo_falla.trim() : null,
    trabajo_reparacion: reparado ? form.trabajo_reparacion.trim() : null,
    fecha_reparacion: reparado ? form.fecha_reparacion : null,
  };
}

function detalle(item, mapa, fase2) {
  if (!fase2) return [];
  if (item.estado === "EN_USO") return [["Maquinaria", maquinaria(mapa, item.equipo_asignado_id)]];
  if (item.estado === "EN_REPARACION") return [["Motivo de falla", item.motivo_falla]];
  if (item.estado === "REPARADO") return [
    ["Motivo de falla", item.motivo_falla], ["Trabajo realizado", item.trabajo_reparacion],
    ["Fecha de reparación", fecha(item.fecha_reparacion)],
  ];
  return [];
}

function Historial({ id, mapa }) {
  const [eventos, setEventos] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    consultar(`/${id}/historial`, { signal: ctrl.signal })
      .then(datos => {
        if (!ctrl.signal.aborted) setEventos(datos.filter(e => e.implemento_id === id));
      })
      .catch(() => { if (!ctrl.signal.aborted) setError("No se pudo consultar el historial. Cerralo y volvé a abrirlo."); });
    return () => ctrl.abort();
  }, [id]);
  if (error) return <p role="alert">{error}</p>;
  if (!eventos) return <p role="status">Cargando historial…</p>;
  return (
    <section className="implementos-historial">
      <h4>Historial de movimientos</h4>
      {!eventos.length && <p>Sin movimientos registrados.</p>}
      {eventos.map(e => (
        <div key={e.id}>
          <small>{new Date(e.registrado_en).toLocaleString("es-AR")} · {e.accion === "INICIAL" ? "Registro inicial" : e.accion === "ALTA" ? "Alta" : "Cambio"}</small>
          <strong>{e.estado_anterior && etiquetaEstado(e.estado_anterior) + " → "}{etiquetaEstado(e.estado_nuevo)}</strong>
          {e.equipo_anterior_id && e.equipo_anterior_id !== e.equipo_nuevo_id && <span>Maquinaria anterior · {maquinaria(mapa, e.equipo_anterior_id)}</span>}
          {detalle({ ...e, estado: e.estado_nuevo, equipo_asignado_id: e.equipo_nuevo_id }, mapa, true)
            .map(([campo, valor]) => <span key={campo}><b>{campo}</b> · {valor}</span>)}
        </div>
      ))}
    </section>
  );
}

function resumen(lista, estados) {
  return [["Total", lista.length], ...estados.map(([codigo, titulo]) =>
    [titulo, lista.filter(i => i.estado === codigo).length])];
}

function generarPDF(lista, estados, mapa, fase2, filtro, termino) {
  const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const hoy = new Date().toLocaleDateString("es-AR");
  pdf.setTextColor(23, 62, 104).setFontSize(16).setFont("helvetica", "bold");
  pdf.text("Control TM  |  Reporte de implementos", 10, 14);
  pdf.setFontSize(10).setFont("helvetica", "normal");
  pdf.text(hoy, 287, 14, { align: "right" });
  const filtros = pdf.splitTextToSize([etiquetaEstado(filtro) || "Todos los estados", termino.trim()].filter(Boolean).join("  /  "), 275);
  pdf.text(filtros, 10, 21);
  const inicio = 24 + filtros.length * 4.5;
  pdf.setFont("helvetica", "bold");
  pdf.text(resumen(lista, estados).map(([titulo, cantidad]) => titulo + ": " + cantidad).join("     |     "), 10, inicio);
  autoTable(pdf, {
    startY: inicio + 5, margin: { left: 10, right: 10, top: 12, bottom: 15 },
    head: [["Interno", "Implemento", "Estado", "Ubicación", "Maquinaria / reparación"]],
    body: lista.map(item => [
      item.interno || "S/N", [item.tipo, item.marca, item.modelo].filter(Boolean).join(" · "),
      etiquetaEstado(item.estado), item.ubicacion_actual || "—",
      detalle(item, mapa, fase2).map(([campo, valor]) => campo + ": " + valor).join("\n") || "—",
    ]),
    styles: { fontSize: 9, cellPadding: 2.5, overflow: "linebreak" },
    headStyles: { fillColor: [23, 62, 104] },
    columnStyles: { 0: { cellWidth: 23 }, 1: { cellWidth: 59 }, 2: { cellWidth: 36 }, 3: { cellWidth: 43 } },
    rowPageBreak: "avoid",
    didDrawPage: ({ pageNumber }) => {
      pdf.setFontSize(8).setTextColor(71, 85, 105);
      pdf.text("Control TM · Implementos", 10, 203);
      pdf.text("Página " + pageNumber, 287, 203, { align: "right" });
    },
  });
  return pdf;
}

export default function Implementos({ onVolver }) {
  const [implementos, setImplementos] = useState([]);
  const [busqueda, setBusqueda] = useState("");
  const [mostrarFormulario, setMostrarFormulario] = useState(false);
  const [editandoId, setEditandoId] = useState(null);
  const [formulario, setFormulario] = useState(FORM_INICIAL);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");
  const [mensaje, setMensaje] = useState("");

  const [fase2, setFase2] = useState(null);
  const [equipos, setEquipos] = useState([]);
  const [aviso, setAviso] = useState("");
  const [buscarEquipo, setBuscarEquipo] = useState("");
  const [historial, setHistorial] = useState(null);
  const [reporte, setReporte] = useState(false);
  const [filtro, setFiltro] = useState("");
  const [recarga, setRecarga] = useState(0);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    const { signal } = ctrl;
    async function cargar() {
      try {
        const lista = await consultar("", { signal });
        if (signal.aborted) return;
        setImplementos(lista);
        const fase = await detectarFase(lista, signal);
        if (!signal.aborted) setFase2(fase);
      } catch {
        if (!signal.aborted) setError("No se pudo cargar el inventario. Revisá la conexión y volvé a intentar.");
      } finally {
        if (!signal.aborted) setCargando(false);
      }
    }
    cargar();
    return () => ctrl.abort();
  }, [intento]);

  useEffect(() => {
    if (!fase2) return;
    const ctrl = new AbortController();
    consultar("/maquinarias", { signal: ctrl.signal })
      .then(lista => {
        if (!ctrl.signal.aborted) setEquipos(lista.filter(e => e.categoria === "MAQUINARIA"));
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setAviso("No se pudieron cargar las maquinarias. Se muestran los IDs vinculados.");
      });
    return () => ctrl.abort();
  }, [fase2, recarga]);

  const mapa = useMemo(() => new Map(equipos.map(e => [e.id, e])), [equipos]);
  const estados = ESTADOS.filter(([codigo]) => fase2 || codigo !== "REPARADO");
  const original = implementos.find(i => i.id === editandoId);
  const filtrados = implementos.filter(i =>
    (!reporte || !filtro || i.estado === filtro) &&
    (coincide(i, busqueda) || (!reporte && normalizar([i.numero_serie, i.ubicacion_actual].join(" ")).includes(normalizar(busqueda))))
  );
  const seleccion = Number(formulario.equipo_asignado_id);
  const opciones = equipos.filter(e => coincide(e, buscarEquipo) || e.id === seleccion);

  function abrir(item) {
    const campos = [...Object.keys(FORM_INICIAL), ...OPERATIVOS];
    setFormulario(Object.fromEntries(campos.map(c => [c, item?.[c] ?? FORM_INICIAL[c] ?? ""])));
    setEditandoId(item?.id ?? null);
    setMostrarFormulario(true);
    setBuscarEquipo("");
    setHistorial(null);
    setMensaje("");
    setError("");
  }

  function cambiarCampo(campo, valor) {
    setFormulario(actual => ({ ...actual, [campo]: valor }));
    setError("");
  }

  async function guardarImplemento(evento) {
    evento.preventDefault();
    setError("");
    try {
      const payload = preparar(formulario, original, fase2);
      setGuardando(true);
      const esEdicion = editandoId !== null;
      const datos = await consultar(esEdicion ? "/" + editandoId : "", {
        method: esEdicion ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setImplementos((actuales) => esEdicion
        ? actuales.map((item) => item.id === datos.id ? datos : item)
        : [...actuales, datos]
      );
      setBusqueda("");
      setMostrarFormulario(false);
      setEditandoId(null);
      setFormulario({ ...FORM_INICIAL });
      setMensaje(esEdicion ? "Implemento actualizado correctamente." : "Implemento registrado correctamente.");
    } catch (err) {
      setError(err instanceof TypeError ? "No se pudo guardar. Revisá la conexión." : err.message);
    } finally {
      setGuardando(false);
    }
  }

  return (
    <main className="panel panel-tabla implementos-panel">
      <button type="button" className="volver" disabled={guardando} onClick={reporte ? () => { setReporte(false); setBusqueda(""); setFiltro(""); setError(""); } : onVolver}>← Volver{reporte && " al inventario"}</button>

      <header className="implementos-encabezado">
        <div>
          <span>CONTROL TM · INVENTARIO</span>
          <h2>{reporte ? "Reporte de implementos" : "Implementos"}</h2>
          <p>Inventario de accesorios y herramientas de trabajo sin motor ni horómetro.</p>
        </div>
        <div className="implementos-botones">
          {reporte ? (
            <button type="button" disabled={!filtrados.length} onClick={() => {
              try {
                generarPDF(filtrados, estados, mapa, fase2, filtro, busqueda).save("implementos-" + (filtro || "todos") + ".pdf");
              } catch {
                setError("No se pudo generar el PDF.");
              }
            }}>Descargar PDF</button>
          ) : <>
            <button type="button" disabled={mostrarFormulario || fase2 === null} onClick={() => {
              setReporte(true); setBusqueda(""); setHistorial(null); setMensaje("");
            }}>Reporte</button>
            <button type="button" disabled={mostrarFormulario || fase2 === null} onClick={() => abrir()}>+ Nuevo implemento</button>
          </>}
        </div>
      </header>

      {fase2 === false && <p className="implementos-aviso">Fase 1 · El inventario todavía no admite vínculos, reparaciones detalladas ni historial.</p>}
      {aviso && <div className="implementos-aviso" role="status">{aviso}
        <button type="button" onClick={() => { setAviso(""); setRecarga(n => n + 1); }}>Reintentar</button>
      </div>}

      {reporte && (
        <div className="implementos-form-grid implementos-filtros">
          <label>Buscar en el reporte
            <input type="search" maxLength={100} placeholder="Interno, tipo, marca o modelo" value={busqueda} onChange={e => setBusqueda(e.target.value)} />
          </label>
          <label>Estado
            <select value={filtro} onChange={e => setFiltro(e.target.value)}>
              <option value="">Todos los estados</option>
              {estados.map(([codigo, titulo]) => <option key={codigo} value={codigo}>{titulo}</option>)}
            </select>
          </label>
        </div>
      )}
      <section className="implementos-resumen" aria-label="Resumen de implementos">
        {resumen(reporte ? filtrados : implementos, estados).map(([titulo, cantidad]) =>
          <div key={titulo}><span>{titulo}</span><strong>{cargando ? "…" : cantidad}</strong></div>
        )}
      </section>
      {mensaje && <p className="implementos-exito" role="status">{mensaje}</p>}
      {error && !mostrarFormulario && <p className="implementos-error" role="alert">{error}</p>}
      {!cargando && fase2 === null && <button type="button" onClick={() => {
        setCargando(true); setError(""); setIntento(n => n + 1);
      }}>Reintentar</button>}

      {mostrarFormulario && (
        <form className="implementos-formulario" onSubmit={guardarImplemento}>
          <div className="implementos-formulario-titulo">
            <h3>{editandoId !== null ? "Editar implemento" : "Registrar implemento"}</h3>
            <button type="button" onClick={() => { setMostrarFormulario(false); setError(""); }} disabled={guardando}>Cerrar</button>
          </div>
          <fieldset disabled={guardando} className="implementos-form-grid">
            <label>Interno (opcional)
              <input autoFocus value={formulario.interno} maxLength={30} onChange={(e) => cambiarCampo("interno", e.target.value)} placeholder="Ej.: 171" />
            </label>
            <label>Tipo de implemento *
              <input required value={formulario.tipo} maxLength={100} onChange={(e) => cambiarCampo("tipo", e.target.value)} placeholder="Ej.: Desmalezadora" />
            </label>
            <label>Marca
              <input value={formulario.marca} maxLength={100} onChange={(e) => cambiarCampo("marca", e.target.value)} />
            </label>
            <label>Modelo
              <input value={formulario.modelo} maxLength={100} onChange={(e) => cambiarCampo("modelo", e.target.value)} />
            </label>
            <label>Número de serie
              <input value={formulario.numero_serie} maxLength={100} onChange={(e) => cambiarCampo("numero_serie", e.target.value)} />
            </label>
            <label>Estado
              <select value={formulario.estado} onChange={(e) => cambiarCampo("estado", e.target.value)}>
                {estados.map(([valor, titulo]) => <option key={valor} value={valor}>{titulo}</option>)}
              </select>
            </label>
            {fase2 && formulario.estado === "EN_USO" && <>
              {heredado(original) && !seleccion && <p className="implementos-campo-ancho implementos-aviso">
                El interno 04 se registró sin maquinaria. Podés editar solo las observaciones, vincular una máquina o cambiar el estado.
              </p>}
              <label>Buscar maquinaria
                <input type="search" placeholder="Interno, marca, modelo o tipo" value={buscarEquipo} onChange={e => setBuscarEquipo(e.target.value)} />
              </label>
              <label>Maquinaria vinculada{!heredado(original) && " *"}
                <select value={formulario.equipo_asignado_id} onChange={e => cambiarCampo("equipo_asignado_id", e.target.value)}>
                  <option value="">Seleccionar maquinaria</option>
                  {!!seleccion && !mapa.has(seleccion) && <option value={seleccion}>Maquinaria ID {seleccion}</option>}
                  {opciones.map(e => <option key={e.id} value={e.id}>{nombre(e)}</option>)}
                </select>
                {buscarEquipo && !equipos.some(e => coincide(e, buscarEquipo)) && <small>Sin coincidencias para esa búsqueda.</small>}
              </label>
            </>}
            {fase2 && ["EN_REPARACION", "REPARADO"].includes(formulario.estado) &&
              <label className="implementos-campo-ancho">Motivo de falla *
                <textarea rows={2} value={formulario.motivo_falla} onChange={e => cambiarCampo("motivo_falla", e.target.value)} />
              </label>}
            {fase2 && formulario.estado === "REPARADO" && <>
              <label>Trabajo realizado *
                <textarea rows={3} value={formulario.trabajo_reparacion} onChange={e => cambiarCampo("trabajo_reparacion", e.target.value)} />
              </label>
              <label>Fecha real de reparación *
                <input type="date" min="0001-01-01" max="9999-12-31" value={formulario.fecha_reparacion} onChange={e => cambiarCampo("fecha_reparacion", e.target.value)} />
              </label>
            </>}
            <label className="implementos-campo-ancho">Ubicación actual
              <input value={formulario.ubicacion_actual} maxLength={150} onChange={(e) => cambiarCampo("ubicacion_actual", e.target.value)} placeholder="Ej.: Taller, Nucete, Castillo" />
            </label>
            <label className="implementos-campo-ancho">Observaciones
              <textarea rows={3} value={formulario.observaciones} onChange={(e) => cambiarCampo("observaciones", e.target.value)} placeholder="Estado general, reparaciones pendientes, accesorios..." />
            </label>
          </fieldset>
          {error && <p className="implementos-error" role="alert">{error}</p>}
          <div className="implementos-acciones">
            <button type="button" className="implementos-secundario" onClick={() => { setMostrarFormulario(false); setError(""); }} disabled={guardando}>Cancelar</button>
            <button type="submit" disabled={guardando}>{guardando ? "Guardando..." : editandoId !== null ? "Guardar cambios" : "Registrar implemento"}</button>
          </div>
        </form>
      )}

      {!mostrarFormulario && <>
      {!reporte && <div className="implementos-buscador">
        <input type="search" aria-label="Buscar implementos" placeholder="Buscar por interno, tipo, marca, modelo o ubicación..." value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
        <span>{filtrados.length} implementos</span>
      </div>}

      {cargando ? (
        <p>Cargando implementos...</p>
      ) : fase2 === null ? null : filtrados.length === 0 ? (
        <p className="implementos-vacio">{implementos.length === 0 ? "Todavía no hay implementos registrados." : "No se encontraron implementos con esa búsqueda."}</p>
      ) : (
        <section className="implementos-lista" aria-label="Listado de implementos">
          {filtrados.map((item) => (
            <article className="implementos-card" key={item.id}>
              <div className="implementos-card-cabecera">
                <div>
                  <strong>{item.interno ? `Interno ${item.interno}` : "Sin interno"}</strong>
                  <h3>{item.tipo}</h3>
                  <p>{[item.marca, item.modelo].filter(Boolean).join(" · ") || "Sin marca o modelo"}</p>
                </div>
                <span className={`implementos-estado implementos-estado-${item.estado.toLowerCase()}`}>
                  {etiquetaEstado(item.estado)}
                </span>
              </div>
              <div className="implementos-card-datos">
                <span><b>Ubicación:</b> {item.ubicacion_actual || "Sin asignar"}</span>
                {detalle(item, mapa, fase2).map(([campo, valor]) =>
                  <span key={campo}><b>{campo}</b> · {valor}</span>
                )}
                <span><b>N.º serie:</b> {item.numero_serie || "—"}</span>
              </div>
              {item.observaciones && <p className="implementos-observaciones">{item.observaciones}</p>}
              {!reporte && <div className="implementos-botones">
                <button type="button" onClick={() => abrir(item)}>Editar implemento</button>
                {fase2 && <button type="button" className="implementos-secundario"
                  aria-expanded={historial === item.id}
                  onClick={() => setHistorial(historial === item.id ? null : item.id)}>
                  {historial === item.id ? "Cerrar historial" : "Ver historial"}
                </button>}
              </div>}
              {historial === item.id && <Historial key={item.id} id={item.id} mapa={mapa} />}
            </article>
          ))}
        </section>
      )}
      </>}
    </main>
  );
}
