console.log("Script loaded");

// ─── Layout constants ────────────────────────────────────────────────────────
const margin     = { top: 28, right: 40, bottom: 62, left: 78 };
const fullWidth  = 880;
const fullHeight = 600;
const width      = fullWidth  - margin.left - margin.right;
const height     = fullHeight - margin.top  - margin.bottom;

// ─── Variable definitions ────────────────────────────────────────────────────
const options = ['TMAX','TMIN','TAVG','PRCP','AWND'];
const optionLabels = {
    TMAX: "Max Temperature (°F)",
    TMIN: "Min Temperature (°F)",
    TAVG: "Avg Temperature (°F)",
    PRCP: "Precipitation (in)",
    AWND: "Avg Wind Speed (mph)"
};

const TRANSITION_MS = 600;   // point enter/update animation duration

// ─── App state ───────────────────────────────────────────────────────────────
let allData = [];
let filters = {
    tmax_min: null, tmax_max: null,
    prcp_min: null, prcp_max: null,
    awnd_min: null, awnd_max: null,
    station_q: ''
};

let xVar = 'TMAX', yVar = 'PRCP', sizeVar = 'AWND', colorVar = 'TMAX';
let histVar = 'TMAX';   // variable shown in the linked histogram
let targetDay = 1;
let minDay = 1, maxDay = 365;

let xScale, yScale, sizeScale, colorScale;
let zoomBehavior;
let showAllData = false;   // toggled by the "Show all" button

// D3 interpolator to use per variable (temperature diverging, others sequential)
const colorInterpolators = {
    TMAX: d3.interpolateRdYlBu,   // reversed below so hot=red, cold=blue
    TMIN: d3.interpolateRdYlBu,
    TAVG: d3.interpolateRdYlBu,
    PRCP: d3.interpolateBlues,
    AWND: d3.interpolatePurples,
};
// Temperature scales run reversed (high value → red end of RdYlBu)
const colorReversed = new Set(['TMAX','TMIN','TAVG']);

const SAMPLE_SIZE = 500;   // representative sample shown by default

// ─── Date parsers ────────────────────────────────────────────────────────────
const parseYYYYMMDD  = d3.timeParse("%Y%m%d");
const parseHyphen    = d3.timeParse("%Y-%m-%d");

function parseDateFlexible(s) {
    if (!s) return null;
    return parseYYYYMMDD(s) || parseHyphen(s);
}

function parseNumber(v) {
    const n = +v;
    return isNaN(n) ? NaN : n;
}

// ─── Build SVG skeleton ──────────────────────────────────────────────────────

const svg = d3.select('#vis').append('svg')
    .attr('viewBox', `0 0 ${fullWidth} ${fullHeight}`)
    .attr('preserveAspectRatio', 'xMidYMid meet');

// Background rect — transparent in light mode, dark in dark mode (via CSS)
svg.append('rect')
    .attr('class', 'svg-bg')
    .attr('width', fullWidth)
    .attr('height', fullHeight)
    .attr('fill', 'transparent');

// Main group translated for margins; everything else lives inside here
const chart = svg.append('g')
    .attr('transform', `translate(${margin.left},${margin.top})`);

// ClipPath: circles that stray outside the axis area are invisible
svg.append('defs').append('clipPath')
    .attr('id', 'chart-clip')
  .append('rect')
    .attr('x', 0).attr('y', 0)
    .attr('width', width).attr('height', height);

// Brush layer sits below the circles so the overlay catches drags on empty space
// but circles on top still receive hover events naturally
const brushG = chart.append('g').attr('class', 'brush');

// The layer that holds data circles; clipped to the chart bounds
const zoomLayer = chart.append('g')
    .attr('class', 'zoom-layer')
    .attr('clip-path', 'url(#chart-clip)');

// Axis groups (outside the clip so labels are never hidden)
const xAxisG = chart.append('g').attr('class','x-axis axis').attr('transform', `translate(0,${height})`);
const yAxisG = chart.append('g').attr('class','y-axis axis');

// Axis labels — appended to the SVG root so we can position with a single transform
const xLabel = svg.append('text').attr('class','x-label').attr('text-anchor','middle');
const yLabel = svg.append('text').attr('class','y-label').attr('text-anchor','middle');

// Tooltip div (appended to body so it can overflow any card boundaries)
const tooltip = d3.select('body').append('div').attr('id','tooltip').style('display','none');

const sliderContainer = d3.select('#slider');
const infoLine        = d3.select('#info');

// ─── Entry point ─────────────────────────────────────────────────────────────

function init() {
    d3.csv('./data/weather.csv', rowConverter)
        .then(data => {
            allData = data.filter(d => d.date && !isNaN(d.TMAX) && !isNaN(d.PRCP) && !isNaN(d.AWND));
            console.log("Loaded rows:", allData.length);

            if (allData.length === 0) {
                d3.select('#value').text('No valid data');
                console.error("No data after parsing — check CSV headers.");
                return;
            }

            minDay    = d3.min(allData, d => d.day);
            maxDay    = d3.max(allData, d => d.day);
            targetDay = minDay ?? 1;

            setupInteractions();
            updateVis();
            drawHistogram([]);
        })
        .catch(err => {
            console.error("Error reading CSV:", err);
            d3.select('#value').text('Error loading data — see console');
        });
}

// Convert a raw CSV row into a typed object
function rowConverter(d) {
    const raw  = d.DATE || d.date || d.Date;
    const date = parseDateFlexible(raw);
    // day-of-year: 1–365
    const day  = date ? d3.timeDay.count(d3.timeYear(date), date) + 1 : null;
    return {
        id:      (d.STATION || d.station || '') + "_" + raw,
        station: d.STATION  || d.station  || '',
        date,
        day,
        TMAX: parseNumber(d.TMAX),
        TMIN: parseNumber(d.TMIN),
        TAVG: parseNumber(d.TAVG),
        PRCP: parseNumber(d.PRCP),
        AWND: parseNumber(d.AWND)
    };
}

// ─── Interaction setup ───────────────────────────────────────────────────────

function setupInteractions() {

    // Populate all three variable dropdowns with the same option list
    d3.selectAll('.variable').each(function() {
        d3.select(this).selectAll('option')
            .data(options).join('option')
            .attr('value', d => d)
            .text(d => optionLabels[d]);
    });
    d3.select('#xVariable').property('value', xVar);
    d3.select('#yVariable').property('value', yVar);
    d3.select('#sizeVariable').property('value', sizeVar);
    d3.select('#colorVariable').property('value', colorVar);
    d3.select('#histVariable').property('value', histVar);

    d3.selectAll('.variable').on('change', function() {
        const id  = d3.select(this).attr('id');
        const val = d3.select(this).property('value');
        if (id === 'xVariable')     { xVar     = val; updateVis(); }
        if (id === 'yVariable')     { yVar     = val; updateVis(); }
        if (id === 'sizeVariable')  { sizeVar  = val; updateVis(); }
        if (id === 'colorVariable') {
            colorVar = val;
            rebuildColorScale(zoomLayer.selectAll('.points').data());
            zoomLayer.selectAll('.points').style('fill', d => colorScale(d[colorVar]));
        }
        if (id === 'histVariable') {
            histVar = val;
            const selected = zoomLayer.selectAll('.selected').data();
            const dayData  = zoomLayer.selectAll('.points').data();
            drawHistogram(selected.length > 0
                ? selected.map(d => d[histVar])
                : dayData.map(d => d[histVar])
            );
        }
    });

    // Day-of-year slider — read the rendered container width so it fills the card
    const sliderAreaW = sliderContainer.node().getBoundingClientRect().width || fullWidth;
    const sliderSvgW  = Math.max(400, sliderAreaW - 4);
    const sliderW     = sliderSvgW - 64;  // 32px handle room each side

    const slider = d3.sliderHorizontal()
        .min(minDay).max(maxDay).step(1)
        .width(sliderW)
        .displayValue(false)
        .default(targetDay)
        .on('onchange', val => {
            targetDay = Math.round(val);
            d3.select('#value').text(`Day: ${targetDay}`);
            showAllData = false;
            updateVis();
        });

    sliderContainer.selectAll('*').remove();
    sliderContainer.append('svg').attr('width', sliderSvgW).attr('height', 56)
        .append('g').attr('transform','translate(32,22)').call(slider);
    d3.select('#value').text(`Day: ${targetDay}`);

    // Pre-fill filter inputs with the full data range so users have a sensible
    // starting point and the arrow buttons (from step attr) have meaningful bounds.
    // These are display defaults only — no filter is applied until Apply is clicked.
    const tmaxExt = d3.extent(allData, d => d.TMAX);
    const prcpExt = d3.extent(allData, d => d.PRCP);
    const awndExt = d3.extent(allData, d => d.AWND);

    // Store defaults on the window so populateFilterDefaults() can restore them
    window._filterDefaults = { tmaxExt, prcpExt, awndExt };

    populateFilterDefaults();

    // Scroll = zoom. Middle-drag = pan. Left-drag = brush select.
    // D3 zoom is used only for scroll zoom and as the transform store for middle-drag.
    // Its built-in drag behaviour is disabled so left-click is free for the brush.
    zoomBehavior = d3.zoom()
        .scaleExtent([0.5, 20])
        .filter(event => event.type === 'wheel') // scroll only — no drag via zoom
        .on('zoom', zoomed);

    svg.call(zoomBehavior);

    // Middle-drag pan — manually applies a translate to the stored zoom transform
    svg.on('mousedown.middlepan', function(event) {
        if (event.button !== 1) return;
        event.preventDefault();

        const startX = event.clientX;
        const startY = event.clientY;
        const t0     = d3.zoomTransform(svg.node());

        function onMove(e) {
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            svg.call(zoomBehavior.transform, t0.translate(dx / t0.k, dy / t0.k));
        }
        function onUp() {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup',   onUp);
        }
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup',   onUp);
    });

    // Left-drag = brush select.
    // brushG is declared in the SVG skeleton below zoomLayer, so circles sit on top
    // in z-order and receive hover events while the brush overlay catches drags underneath.
    const brush = d3.brush()
        .extent([[0, 0], [width, height]])
        .on('brush', brushed)
        .on('end',   brushEnded);

    brushG.call(brush);

    d3.select('#resetZoom').on('click', () => {
        svg.transition().duration(600).call(zoomBehavior.transform, d3.zoomIdentity);
    });

    d3.select('#darkToggle').on('click', () => {
        const isDark = document.body.classList.toggle('dark');
        d3.select('#darkToggle').text(isDark ? '☀️' : '🌙');
        applyAxisTheme(isDark);
    });

    d3.select('#applyFilters').on('click', () => { readFiltersFromUI(); showAllData = false; updateVis(); });
    d3.select('#clearFilters').on('click', () => {
        populateFilterDefaults();
        filters = { tmax_min:null, tmax_max:null, prcp_min:null, prcp_max:null, awnd_min:null, awnd_max:null, station_q:'' };
        showAllData = false;
        updateVis();
    });
}

// ─── Filter helpers ──────────────────────────────────────────────────────────

function readFiltersFromUI() {
    function valOrNull(sel) {
        const v = d3.select(sel).property('value');
        return v === '' ? null : +v;
    }
    filters.tmax_min  = valOrNull('#filter-tmax-min');
    filters.tmax_max  = valOrNull('#filter-tmax-max');
    filters.prcp_min  = valOrNull('#filter-prcp-min');
    filters.prcp_max  = valOrNull('#filter-prcp-max');
    filters.awnd_min  = valOrNull('#filter-awnd-min');
    filters.awnd_max  = valOrNull('#filter-awnd-max');
    filters.station_q = (d3.select('#filter-station-q').property('value') || '').trim().toLowerCase();
}

function populateFilterDefaults() {
    const d = window._filterDefaults;
    if (!d) return;
    const { tmaxExt, prcpExt, awndExt } = d;
    d3.select('#filter-tmax-min').attr('min', Math.floor(tmaxExt[0])).attr('max', Math.ceil(tmaxExt[1])).property('value', Math.floor(tmaxExt[0]));
    d3.select('#filter-tmax-max').attr('min', Math.floor(tmaxExt[0])).attr('max', Math.ceil(tmaxExt[1])).property('value', Math.ceil(tmaxExt[1]));
    d3.select('#filter-prcp-min').attr('min', 0).attr('max', Math.ceil(prcpExt[1] * 10) / 10).property('value', 0);
    d3.select('#filter-prcp-max').attr('min', 0).attr('max', Math.ceil(prcpExt[1] * 10) / 10).property('value', Math.ceil(prcpExt[1] * 10) / 10);
    d3.select('#filter-awnd-min').attr('min', Math.floor(awndExt[0])).attr('max', Math.ceil(awndExt[1])).property('value', Math.floor(awndExt[0]));
    d3.select('#filter-awnd-max').attr('min', Math.floor(awndExt[0])).attr('max', Math.ceil(awndExt[1])).property('value', Math.ceil(awndExt[1]));
    d3.select('#filter-station-q').property('value', '');
}

function getFilteredAllData() {
    return allData.filter(d => {
        if (filters.tmax_min  !== null && d.TMAX < filters.tmax_min)  return false;
        if (filters.tmax_max  !== null && d.TMAX > filters.tmax_max)  return false;
        if (filters.prcp_min  !== null && d.PRCP < filters.prcp_min)  return false;
        if (filters.prcp_max  !== null && d.PRCP > filters.prcp_max)  return false;
        if (filters.awnd_min  !== null && d.AWND < filters.awnd_min)  return false;
        if (filters.awnd_max  !== null && d.AWND > filters.awnd_max)  return false;
        if (filters.station_q && (!d.station || !d.station.toLowerCase().includes(filters.station_q))) return false;
        return true;
    });
}

// ─── Theme helpers ────────────────────────────────────────────────────────────

function isDarkMode() {
    return document.body.classList.contains('dark');
}

// Recolors all SVG axis lines, ticks, and labels to match the current theme.
function applyAxisTheme(dark) {
    const col = dark ? '#c0c8e0' : '#333';
    const muted = dark ? '#6b748f' : '#999';
    svg.selectAll('.axis .tick line, .axis path').attr('stroke', col);
    svg.selectAll('.axis .tick text').style('fill', col);
    svg.selectAll('.x-label, .y-label').style('fill', dark ? '#a0a9c0' : '#555');
    // Histogram axis — redraw will pick it up, but recolor any live ones now
    d3.selectAll('#histogram text').style('fill', dark ? '#c0c8e0' : null);
    d3.selectAll('#histogram path, #histogram line').attr('stroke', dark ? '#4a5068' : null);
}

// Pads a [min, max] extent by 5% on each side so points don't sit on the axes.
// Handles degenerate cases (empty or single-value extents).
function padExtent(ext) {
    if (!ext || ext[0] == null || ext[1] == null) return [0, 1];
    if (ext[0] === ext[1]) {
        const v = Math.abs(ext[0]) || 1;
        return [ext[0] - 0.1 * v, ext[1] + 0.1 * v];
    }
    const r = ext[1] - ext[0];
    return [ext[0] - 0.05 * r, ext[1] + 0.05 * r];
}

// ─── Axis update ─────────────────────────────────────────────────────────────

// Pass dayData to bound the scales tightly to what's currently visible.
// Falls back to the full filtered dataset when called before a day is selected
// (e.g. on variable change before the first render, or on filter apply).
function updateAxes(dayData) {
    const domain = (dayData && dayData.length > 0) ? dayData : getFilteredAllData();

    xScale    = d3.scaleLinear().domain(padExtent(d3.extent(domain, d => +d[xVar]))).nice().range([0, width]);
    yScale    = d3.scaleLinear().domain(padExtent(d3.extent(domain, d => +d[yVar]))).nice().range([height, 0]);
    sizeScale = d3.scaleSqrt().domain(padExtent(d3.extent(domain, d => +d[sizeVar]))).range([3, 20]);

    // Zoom is reset to identity before this is called, so base scales are correct as-is
    xAxisG.transition().duration(200).call(d3.axisBottom(xScale).ticks(6));
    yAxisG.transition().duration(200).call(d3.axisLeft(yScale).ticks(6));
    xAxisG.selectAll('text').style('font-size', '11px');
    yAxisG.selectAll('text').style('font-size', '11px');

    // X label: centered below the chart
    xLabel
        .attr('x', margin.left + width / 2)
        .attr('y', margin.top + height + 50)
        .style('font-size', '13px')
        .text(optionLabels[xVar]);

    // Y label: single transform handles both the position and the rotation.
    yLabel
        .attr('x', 0).attr('y', 0)
        .attr('transform', `translate(${margin.left - 54}, ${margin.top + height / 2}) rotate(-90)`)
        .style('font-size', '13px')
        .text(optionLabels[yVar]);

    // Keep axis colors consistent with the current theme after every redraw
    applyAxisTheme(isDarkMode());
}

// ─── Main draw ───────────────────────────────────────────────────────────────

function updateVis() {
    const fAll      = getFilteredAllData();
    const fullDay   = fAll.filter(d => d.day === targetDay);
    const totalCount = fullDay.length;
    console.log(`Day ${targetDay}: ${totalCount} points`);

    // Stratified sample: divide into TMAX quintiles, draw proportionally from each
    // so the displayed distribution mirrors the full dataset.
    let dayData;
    if (showAllData || totalCount <= SAMPLE_SIZE) {
        dayData = fullDay;
    } else {
        dayData = stratifiedSample(fullDay, SAMPLE_SIZE);
    }

    // Info line: show count + toggle button
    const isSampled = !showAllData && totalCount > SAMPLE_SIZE;
    infoLine.html(
        isSampled
            ? `Showing <strong>${dayData.length}</strong> of <strong>${totalCount}</strong> points (representative sample). `
              + `<a href="#" id="toggleSample">Show all ${totalCount}</a>`
            : totalCount === 0
                ? `No data for day ${targetDay}.`
                : `Showing all <strong>${totalCount}</strong> points. `
                  + (totalCount > SAMPLE_SIZE
                      ? `<a href="#" id="toggleSample">Show sample</a>`
                      : '')
    );

    // Dynamic title: "X vs Y — Month Day, 2017"
    const titleDate = new Date(2017, 0, targetDay); // Jan 1 + (day-1) days
    const dateStr   = titleDate.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    d3.select('#chart-title').text(`${optionLabels[xVar]} vs. ${optionLabels[yVar]} — ${dateStr}`);
    d3.select('#toggleSample').on('click', function(e) {
        e.preventDefault();
        showAllData = !showAllData;
        updateVis();
    });

    // Refit scales to this day's data and reset the zoom transform to identity.
    // Keeping a stale pan/zoom when the domain changes causes points to snap to
    // wrong positions, since the old transform is meaningless on a new scale domain.
    updateAxes(dayData);
    svg.call(zoomBehavior.transform, d3.zoomIdentity);

    rebuildColorScale(dayData);

    const transform = d3.zoomTransform(svg.node()); // always identity here
    const zx = transform.rescaleX(xScale);
    const zy = transform.rescaleY(yScale);

    zoomLayer.selectAll('.points')
        .data(dayData, d => d.id)
        .join(
            enter => enter.append('circle')
                .attr('class', 'points')
                .attr('cx', d => zx(d[xVar]))
                .attr('cy', d => zy(d[yVar]))
                .attr('r', 0)
                .style('fill', getColor)
                .style('opacity', 0.8)
                .on('mouseover', function(event, d) {
                    tooltip.style('display', 'block')
                        .html(`<strong>${d.station || '—'}</strong><br/>
                               ${d.date ? d3.timeFormat("%Y-%m-%d")(d.date) : ''}<br/>
                               TMAX: ${fmt(d.TMAX)} &nbsp; PRCP: ${fmt(d.PRCP)} &nbsp; AWND: ${fmt(d.AWND)}`)
                        .style('left', (event.pageX + 12) + 'px')
                        .style('top',  (event.pageY + 12) + 'px');
                    d3.select(this).raise().classed('hovered', true)
                        .style('stroke', 'black').style('stroke-width', '1.5px');
                })
                .on('mousemove', function(event) {
                    tooltip.style('left', (event.pageX + 12) + 'px')
                           .style('top',  (event.pageY + 12) + 'px');
                })
                .on('mouseout', function() {
                    tooltip.style('display', 'none');
                    d3.select(this).classed('hovered', false).style('stroke', 'none');
                })
                .transition().duration(TRANSITION_MS)
                .attr('r', d => safeRadius(sizeScale, d[sizeVar])),

            update => update.transition().duration(TRANSITION_MS)
                .attr('cx', d => zx(d[xVar]))
                .attr('cy', d => zy(d[yVar]))
                .attr('r',  d => safeRadius(sizeScale, d[sizeVar]))
                .style('fill', getColor),

            exit => exit.transition().duration(300).attr('r', 0).remove()
        );

    // Clear the selection panel and histogram whenever the day/variable changes
    d3.select('#sel-items').html('');
    drawHistogram([]);
}

// ─── Zoom handler ────────────────────────────────────────────────────────────

function zoomed(event) {
    const zx = event.transform.rescaleX(xScale);
    const zy = event.transform.rescaleY(yScale);

    // Move existing circles to their new screen positions
    zoomLayer.selectAll('.points')
        .attr('cx', d => zx(d[xVar]))
        .attr('cy', d => zy(d[yVar]));

    xAxisG.call(d3.axisBottom(zx).ticks(6));
    yAxisG.call(d3.axisLeft(zy).ticks(6));
}

// ─── Brush handlers ──────────────────────────────────────────────────────────

function brushed(event) {
    const sel = event.selection;
    if (!sel) return;

    const [[x0, y0],[x1, y1]] = sel;
    const transform = d3.zoomTransform(svg.node());
    const zx = transform.rescaleX(xScale);
    const zy = transform.rescaleY(yScale);

    // Convert pixel selection back to data-space bounds (y is inverted)
    const dx0 = zx.invert(x0), dx1 = zx.invert(x1);
    const dy0 = zy.invert(y1), dy1 = zy.invert(y0);

    const pts = zoomLayer.selectAll('.points').data();
    const selected = pts.filter(d =>
        d[xVar] >= Math.min(dx0,dx1) && d[xVar] <= Math.max(dx0,dx1) &&
        d[yVar] >= Math.min(dy0,dy1) && d[yVar] <= Math.max(dy0,dy1)
    );

    zoomLayer.selectAll('.points')
        .classed('selected', d => selected.includes(d))
        .classed('dimmed',   d => selected.length > 0 && !selected.includes(d));

    updateSelectionPanel(selected);
}

function brushEnded(event) {
    if (!event.selection) {
        zoomLayer.selectAll('.points').classed('selected', false).classed('dimmed', false);
        updateSelectionPanel([]);
    }
}

// ─── Selection panel ─────────────────────────────────────────────────────────

function updateSelectionPanel(selected) {
    if (!selected || selected.length === 0) {
        d3.select('#sel-items').html('<div style="color:#666">No points selected</div>');
        drawHistogram([]);
        return;
    }

    d3.select('#sel-items').html(
        selected.map(d =>
            `<div>
               <strong>${d.station || '—'}</strong>
               ${d.date ? d3.timeFormat("%Y-%m-%d")(d.date) : ''}<br/>
               TMAX: ${fmt(d.TMAX)} &nbsp; PRCP: ${fmt(d.PRCP)} &nbsp; AWND: ${fmt(d.AWND)}
             </div>`
        ).join('')
    );

    drawHistogram(selected.map(d => d[histVar]));
}

// ─── Linked histogram ────────────────────────────────────────────────────────

function drawHistogram(values) {
    const svgHist = d3.select('#histogram');
    svgHist.selectAll('*').remove();

    if (!values || values.length === 0) {
        svgHist.append('text').attr('x',10).attr('y',20).attr('fill','#666').text('No selection');
        return;
    }

    const vals = values.filter(v => !isNaN(v));
    if (vals.length === 0) {
        svgHist.append('text').attr('x',10).attr('y',20).attr('fill','#666').text(`No numeric ${histVar}`);
        return;
    }

    const node   = svgHist.node();
    const bbox   = node ? node.getBoundingClientRect() : { width: 400, height: 220 };
    const totalW = bbox.width  > 10 ? bbox.width  : 400;
    const totalH = bbox.height > 10 ? bbox.height : 220;

    // Inner margins — extra bottom room for the x-axis label
    const hm = { top: 10, right: 16, bottom: 42, left: 36 };
    const innerW = totalW - hm.left - hm.right;
    const innerH = totalH - hm.top  - hm.bottom;

    const x    = d3.scaleLinear().domain(d3.extent(vals)).nice().range([0, innerW]);
    const bins = d3.bin().domain(x.domain()).thresholds(12)(vals);
    const y    = d3.scaleLinear().domain([0, d3.max(bins, d => d.length)]).range([innerH, 0]);

    const dark     = isDarkMode();
    const axisCol  = dark ? '#c0c8e0' : '#333';
    const labelCol = dark ? '#a0a9c0' : '#555';
    const barFill  = dark ? '#4a7fa5' : '#6baed6';
    const countCol = dark ? '#8899bb' : '#555';

    const g = svgHist.append('g').attr('transform', `translate(${hm.left},${hm.top})`);

    // Bars
    const bar = g.selectAll('.bar').data(bins).join('g')
        .attr('class', 'bar')
        .attr('transform', d => `translate(${x(d.x0)},${y(d.length)})`);

    bar.append('rect')
        .attr('x', 1)
        .attr('width',  d => Math.max(0, x(d.x1) - x(d.x0) - 1))
        .attr('height', d => innerH - y(d.length))
        .attr('fill', barFill);

    // Count labels above bars
    bar.append('text')
        .attr('dy', '-3px').attr('x', 4).attr('y', 0)
        .style('font-size', '11px')
        .style('fill', countCol)
        .text(d => d.length > 0 ? d.length : '');

    // X axis
    const xAxisG_h = g.append('g')
        .attr('transform', `translate(0,${innerH})`)
        .call(d3.axisBottom(x).ticks(5).tickFormat(d3.format('.1~f')));
    xAxisG_h.selectAll('text').style('font-size', '11px').style('fill', axisCol);
    xAxisG_h.selectAll('path, line').attr('stroke', axisCol);

    // X axis label
    g.append('text')
        .attr('x', innerW / 2)
        .attr('y', innerH + 38)
        .attr('text-anchor', 'middle')
        .style('font-size', '12px')
        .style('fill', labelCol)
        .text(optionLabels[histVar]);

    // Y axis
    const yAxisG_h = g.append('g').call(d3.axisLeft(y).ticks(4));
    yAxisG_h.selectAll('text').style('font-size', '11px').style('fill', axisCol);
    yAxisG_h.selectAll('path, line').attr('stroke', axisCol);
}

// ─── Sampling ────────────────────────────────────────────────────────────────

// Stratified sample by TMAX quintile: ensures the returned subset mirrors the
// TMAX distribution of the full dataset rather than clustering near the median.
function stratifiedSample(data, n) {
    if (data.length <= n) return data;

    const sorted = [...data].sort((a, b) => a.TMAX - b.TMAX);
    const buckets = 10;  // deciles
    const result  = [];
    const perBucket = Math.floor(n / buckets);

    for (let i = 0; i < buckets; i++) {
        const lo  = Math.floor(i       * sorted.length / buckets);
        const hi  = Math.floor((i + 1) * sorted.length / buckets);
        const sub = sorted.slice(lo, hi);
        shuffleArray(sub);
        result.push(...sub.slice(0, perBucket));
    }

    // Fill remaining quota from a final shuffle of leftovers
    const needed = n - result.length;
    if (needed > 0) {
        const picked = new Set(result);
        const rest   = data.filter(d => !picked.has(d));
        shuffleArray(rest);
        result.push(...rest.slice(0, needed));
    }
    return result;
}

// ─── Visual encoding helpers ─────────────────────────────────────────────────

// Builds colorScale from the extent of colorVar in the provided data.
// Reversed interpolators map high values to the "hot" (red/dark) end.
function rebuildColorScale(data) {
    const ext = d3.extent(data, d => +d[colorVar]);
    const interp = colorInterpolators[colorVar] || d3.interpolateBlues;
    if (colorReversed.has(colorVar)) {
        colorScale = d3.scaleSequential(t => interp(1 - t)).domain(ext);
    } else {
        colorScale = d3.scaleSequential(interp).domain(ext);
    }
}

function getColor(d) {
    const v = +d[colorVar];
    return (isNaN(v) || !colorScale) ? '#aaa' : colorScale(v);
}

// Clamp radius to a sensible range; return a minimum for missing values
function safeRadius(rScale, val) {
    if (val == null || isNaN(val)) return 0;
    return Math.max(1.5, Math.min(rScale(val), 30));
}

// Null-safe value formatter for tooltips
function fmt(v) {
    return (v == null || isNaN(v)) ? '—' : v;
}

// Fisher-Yates in-place shuffle (used to randomly sample non-extreme points)
function shuffleArray(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
}

// ─── Start ───────────────────────────────────────────────────────────────────
window.addEventListener('load', init);