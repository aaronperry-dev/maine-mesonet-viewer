/* Ramps copied from rtma-viewer/rtma_viewer/colors.py.  colors[0] is below levels[0]; the last is above the top level. */
'use strict';
const TEMP_RAMP = {          // WPC max / min temperature forecast legend, deg F, 5 F bins
  levels: [-40, -35, -30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100],
  colors: ['#ff71de', '#ffbee7', '#ffffff', '#d6dbe7', '#bdbede', '#9c9ac6', '#7369ad', '#52288c', '#10007b', '#103c9c', '#0065c6', '#299eff', '#4ac7ff', '#73d7ff', '#adffff', '#31cfc6', '#009a94', '#10555a', '#086d29', '#31a252', '#73c373', '#a5d79c', '#d6ffbd', '#ffffb5', '#ffeb9c', '#ffcf73', '#ffae29', '#ff8e39', '#ff4d29', '#e71818'],
};
const DIFF_RAMP = {          // NWS departure legend, deg F, used for temperature differences
  levels: [-30, -26, -22, -18, -15, -12, -10, -8, -6, -4, -3, -2, -1, 1, 2, 3, 4, 6, 8, 10, 12, 15, 18, 22, 26, 30],
  colors: ['#dc2ece', '#8001fd', '#0432fd', '#035afa', '#047ffa', '#05befd', '#07fbfd', '#06e5ce', '#01cb80', '#067a04', '#02a103', '#02c402', '#04dd04', '#ffffff', '#cbe607', '#fffe08', '#fedd06', '#fcbf05', '#fda005', '#fb8406', '#ff5506', '#f90201', '#da0205', '#de0166', '#dd0396', '#e55ad8', '#db2ecf'],
};
