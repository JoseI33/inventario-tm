# Implementos — integración de Fase 2

El módulo recibe el pool de server.js. Nunca selecciona otra base por su cuenta.
En Fase 1 conserva los cuatro estados anteriores, rechaza los datos nuevos y
responde 409 al pedir historial. Detecta la fase por las columnas y la tabla de
historial. Antes de habilitar Fase 2 verificar también la migración, las claves
foráneas y el trigger habilitado. La detección no reemplaza esa verificación.

| Método | Ruta | Resultado |
| --- | --- | --- |
| GET | /implementos | Lista ordenada por interno |
| POST | /implementos | Alta con tipo obligatorio, estado inicial DISPONIBLE por defecto |
| PUT | /implementos/:id | Edita por ID, conserva campos omitidos que siguen siendo aplicables |
| GET | /implementos/maquinarias | Equipos MAQUINARIA identificados por id |
| GET | /implementos/:id/historial | Eventos del más reciente al más antiguo |

Para EN_USO enviar equipo_asignado_id. Para EN_REPARACION enviar motivo_falla.
Para REPARADO se necesita el motivo (puede conservarse del estado anterior),
trabajo_reparacion y fecha_reparacion manual en formato AAAA-MM-DD.
Al cambiar de estado, omitir los campos que dejan de corresponder o enviarlos
nulos. El servidor los limpia y PostgreSQL registra el movimiento. DISPONIBLE y
FUERA_DE_SERVICIO quedan sin vínculo ni datos de reparación activos.
El interno 04 con ID 3 puede corregir observaciones mientras siga en su
situación heredada. Una vez regularizado se aplican las reglas comunes.

## Pendientes antes del uso multiusuario

Las rutas de Implementos siguen sin autenticación ni autorización. Cualquier
cliente con acceso a la API puede leer y modificar datos. Mantener el entorno
aislado durante las pruebas. El frontend actual tampoco permite cargar todos
los campos de Fase 2.

1. Conectar el formulario de acceso a POST /auth/login. Actualmente el botón
   llama a onLogin directamente. Coordinar el envío de Authorization Bearer
   en todas las peticiones protegidas, la expiración de sesión y el cierre.
2. Registrar GET /auth/me una sola vez al iniciar Express. Hoy se registra
   dentro del login y se acumulan registros al repetirlo. Conservar la
   verificación HS256, issuer tmroldan-api, sub, vencimiento y controles de
   usuario y empresa activos que ya realiza autenticar.
3. Definir permisos de lectura, alta, edición, asignación e historial en
   PostgreSQL. Aplicar autenticar y exigirPermiso en el servidor junto con el
   despliegue del cliente compatible. Incluir el selector de maquinarias y
   verificar permisos sobre cambios operativos dentro del PUT.
4. Definir el alcance por empresa y comprobarlo en cada consulta, incluidos
   equipo vinculado e historial. Revisar el acceso de administradores globales.
   Restringir CORS a orígenes aprobados y revisar la gestión de JWT_SECRET.
5. Probar acceso anónimo, token vencido, usuario inactivo, empresa inactiva,
   rol sin permiso, acceso entre empresas y casos autorizados. Verificar 401
   y 403 y que los rechazos no cambien datos ni generen eventos. Revisar
   privilegios del rol SQL y la atribución del operador en el historial.
