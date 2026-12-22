-- Control TM | Fase 2. Ejecutar completo en una sesión sin transacción abierta.
-- ROLLBACK revierte filas e historial. Las secuencias pueden avanzar.
BEGIN;

DO $pruebas$
DECLARE
  f int;
  a int;
  b int;
  i int;
  caso record;
  restriccion text;
  esquema text;
  tabla text;
BEGIN
  IF NOT (current_database() = 'tmroldan_prueba') THEN
    RAISE EXCEPTION 'Base no autorizada: %', current_database();
  END IF;

  SELECT id INTO STRICT f FROM public.equipos
    WHERE categoria = 'FLOTA' ORDER BY id LIMIT 1 FOR UPDATE;
  SELECT id INTO STRICT a FROM public.equipos
    WHERE categoria = 'MAQUINARIA' ORDER BY id LIMIT 1 FOR UPDATE;
  SELECT id INTO STRICT b FROM public.equipos
    WHERE categoria = 'MAQUINARIA' AND id <> a ORDER BY id LIMIT 1 FOR UPDATE;
  SELECT id INTO STRICT i FROM public.implementos
    WHERE estado = 'DISPONIBLE' AND id <> 3 ORDER BY id LIMIT 1 FOR UPDATE;

  UPDATE public.implementos
    SET observaciones = coalesce(observaciones, '') || ' [prueba]'
    WHERE id = 3 AND interno = '04' AND estado = 'EN_USO'
      AND equipo_asignado_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el caso heredado del ID 3';
  END IF;
  RAISE NOTICE 'OK herencia: se pudieron editar las observaciones';

  UPDATE public.implementos SET equipo_asignado_id = b WHERE id = 3;
  UPDATE public.implementos SET estado = 'EN_USO', equipo_asignado_id = a
    WHERE id = i;

  -- Controles previos: la fila de FLOTA existe y la FK exige MAQUINARIA.
  IF NOT EXISTS (SELECT 1 FROM public.equipos WHERE id = f AND categoria = 'FLOTA')
     OR NOT EXISTS (SELECT 1 FROM public.implementos WHERE id = i
                    AND estado = 'EN_USO' AND equipo_asignado_id = a
                    AND categoria_asignada = 'MAQUINARIA')
     OR NOT EXISTS (SELECT 1 FROM public.implementos WHERE id = 3
                    AND estado = 'EN_USO' AND equipo_asignado_id = b
                    AND categoria_asignada = 'MAQUINARIA') THEN
    RAISE EXCEPTION 'No se prepararon los equipos y vínculos de control';
  END IF;

  FOR caso IN
    SELECT * FROM (VALUES
      ('1',  '23503', 'implementos_equipo_asignado_fk'),
      ('2a', '23514', 'implementos_vinculo_valido'),
      ('2b', 'P0001', NULL),
      ('3',  '23514', 'implementos_reparacion_valida'),
      ('4a', '23514', 'implementos_reparacion_valida'),
      ('4b', '23514', 'implementos_reparacion_valida'),
      ('5',  '23505', 'implementos_pkey'),
      ('6',  '23001', 'implementos_equipo_asignado_fk')
    ) AS t(n, codigo, regla) ORDER BY n
  LOOP
    BEGIN
      CASE caso.n
        WHEN '1' THEN
          -- RI_FKey_check_upd: existe (f, FLOTA), falta (f, MAQUINARIA).
          UPDATE public.implementos SET equipo_asignado_id = f WHERE id = i;
        WHEN '2a' THEN
          -- El CHECK rechaza el vínculo nulo antes del trigger AFTER.
          UPDATE public.implementos SET equipo_asignado_id = NULL WHERE id = i;
        WHEN '2b' THEN
          -- El CHECK admite el ID 3/04, pero el trigger impide reabrir la excepción.
          UPDATE public.implementos SET equipo_asignado_id = NULL WHERE id = 3;
        WHEN '3' THEN
          UPDATE public.implementos SET estado = 'EN_REPARACION',
            equipo_asignado_id = NULL, motivo_falla = NULL WHERE id = i;
        WHEN '4a' THEN
          UPDATE public.implementos SET estado = 'REPARADO',
            equipo_asignado_id = NULL, motivo_falla = 'Fuga',
            trabajo_reparacion = NULL, fecha_reparacion = CURRENT_DATE WHERE id = i;
        WHEN '4b' THEN
          UPDATE public.implementos SET estado = 'REPARADO',
            equipo_asignado_id = NULL, motivo_falla = 'Fuga',
            trabajo_reparacion = 'Cambio de sello', fecha_reparacion = NULL WHERE id = i;
        WHEN '5' THEN
          -- IDENTITY BY DEFAULT acepta un ID explícito. Solo se duplica la PK.
          -- Un UPDATE del vínculo sería una reasignación válida.
          INSERT INTO public.implementos (id, tipo, estado, equipo_asignado_id)
            SELECT id, tipo, 'EN_USO', b FROM public.implementos WHERE id = i;
        WHEN '6' THEN
          -- PostgreSQL 18: RI_FKey_restrict_upd devuelve 23001.
          UPDATE public.equipos SET categoria = 'FLOTA' WHERE id = a;
      END CASE;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS restriccion = CONSTRAINT_NAME,
                              esquema = SCHEMA_NAME, tabla = TABLE_NAME;
      IF SQLSTATE <> caso.codigo THEN
        RAISE;
      END IF;
      IF caso.n = '2b' THEN
        IF SQLERRM <> 'En uso requiere una maquinaria vinculada'
          THEN RAISE; END IF;
      ELSIF restriccion IS DISTINCT FROM caso.regla
         OR esquema IS DISTINCT FROM 'public'
         OR tabla IS DISTINCT FROM 'implementos' THEN
        RAISE;
      END IF;
      RAISE NOTICE 'OK %: rechazo esperado (%, %)', caso.n, SQLSTATE,
        coalesce(caso.regla, 'tm_implementos_movimiento');
      CONTINUE;
    END;
    RAISE EXCEPTION 'FALLÓ %: la operación no produjo el rechazo esperado', caso.n;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM public.implementos WHERE id = i
                 AND estado = 'EN_USO' AND equipo_asignado_id = a)
     OR NOT EXISTS (SELECT 1 FROM public.implementos WHERE id = 3
                    AND estado = 'EN_USO' AND equipo_asignado_id = b) THEN
    RAISE EXCEPTION 'No se conservaron los vínculos de control';
  END IF;
  RAISE NOTICE 'OK: 8 rechazos verificados';
END;
$pruebas$;

ROLLBACK;
