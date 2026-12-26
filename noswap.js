// Board IDs with an STM32F4 or STM32F1 processor: ArduPilot cannot swap TX and RX there
// (UARTDriver::set_options returns false for OPTION_SWAP).
// Made from the ArduPilot tree: MCU and APJ_BOARD_ID of libraries/AP_HAL_ChibiOS/hwdef/*/hwdef.dat,
// names resolved through Tools/AP_Bootloader/board_types.txt, AP_Periph nodes left out.
const noSwapBoards = new Set([
  3, 9, 11, 12, 13, 20, 88, 122, 124, 125, 127, 128, 130, 131, 133, 134, 135, 137,
  212, 213, 1002, 1003, 1011, 1014, 1019, 1021, 1030, 1038, 1054, 1059, 1067, 1068, 1076, 1078, 1081, 1082,
  1096, 1099, 1106, 1107, 1115, 1116, 1119, 1125, 1135, 1136, 1137, 1140, 1143, 1150, 1151, 1152, 1154, 1155,
  1157, 1158, 1161, 1169, 1177, 1180, 1184, 1187, 1190, 1197, 1201, 1333, 1334, 1335, 1351, 1361, 1370, 1380,
  1412, 1417, 1422, 1500, 1504, 1530, 1910, 2501, 5251, 5271, 5406, 5711, 5712, 5713, 5800, 5811, 9750, 9756,
]);
